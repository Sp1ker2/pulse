// Package checker schedules monitor checks and runs them in a worker pool.
package checker

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"sync"
	"time"

	"go.opentelemetry.io/otel"

	"pulse/core/internal/events"
	"pulse/core/internal/netguard"
	"pulse/core/internal/store"
)

type Store interface {
	Monitors(context.Context) ([]store.Monitor, error)
	InsertChecks(context.Context, []store.Check) error
}

type Publisher interface {
	PublishCheck(context.Context, events.CheckEvent) error
}

type Checker struct {
	db      Store
	bus     Publisher
	client  *http.Client
	workers int
	reload  chan struct{}
}

func New(db Store, bus Publisher, client *http.Client, workers int) *Checker {
	return &Checker{db: db, bus: bus, client: client, workers: workers, reload: make(chan struct{}, 1)}
}

// Reload makes the scheduler pick up monitor changes now, not in 5 seconds.
func (c *Checker) Reload() {
	select {
	case c.reload <- struct{}{}:
	default:
	}
}

type job struct {
	monitor store.Monitor
	region  string
}

// Run blocks until ctx is cancelled, then finishes running checks and saves them.
func (c *Checker) Run(ctx context.Context) {
	jobs := make(chan job, c.workers*4)
	results := make(chan store.Check, 256)

	var workers sync.WaitGroup
	for range c.workers {
		workers.Go(func() {
			for j := range jobs {
				// Detached: a check in flight at shutdown should finish normally.
				results <- c.process(context.WithoutCancel(ctx), j)
			}
		})
	}
	var writer sync.WaitGroup
	writer.Go(func() { c.write(results) })

	c.schedule(ctx, jobs)
	close(jobs)
	workers.Wait()
	close(results)
	writer.Wait()
}

func (c *Checker) schedule(ctx context.Context, jobs chan<- job) {
	next := map[int64]time.Time{}
	var monitors []store.Monitor
	load := func() {
		list, err := c.db.Monitors(ctx)
		if err != nil {
			if ctx.Err() == nil {
				slog.Error("load monitors", "err", err)
			}
			return // keep checking what we already know
		}
		monitors = list
	}
	load()
	tick, refresh := time.NewTicker(250*time.Millisecond), time.NewTicker(5*time.Second)
	defer tick.Stop()
	defer refresh.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-refresh.C:
			load()
		case <-c.reload:
			load()
		case now := <-tick.C:
			for _, m := range monitors {
				if !m.Enabled || now.Before(next[m.ID]) {
					continue
				}
				next[m.ID] = nextRun(next[m.ID], now, time.Duration(m.IntervalS)*time.Second)
				for _, region := range m.Regions {
					select {
					case jobs <- job{m, region}:
					default:
						// Dropping beats queueing: a late check measures nothing.
						slog.Warn("check skipped, workers are busy", "monitor", m.ID, "region", region)
					}
				}
			}
		}
	}
}

// nextRun counts from the planned time, not from now: otherwise the delay of
// every tick would add up. After a long pause it starts over without a burst.
func nextRun(planned, now time.Time, interval time.Duration) time.Time {
	if next := planned.Add(interval); next.After(now) {
		return next
	}
	return now.Add(interval)
}

func (c *Checker) process(ctx context.Context, j job) store.Check {
	ctx, span := otel.Tracer("checker").Start(ctx, "check")
	defer span.End()
	res := c.Probe(ctx, j.monitor, j.region)
	if !res.OK {
		// One retry filters out single packet loss and connection resets.
		time.Sleep(300 * time.Millisecond)
		res = c.Probe(ctx, j.monitor, j.region)
	}
	if err := c.bus.PublishCheck(ctx, events.CheckEvent{Check: res, Public: j.monitor.IsPublic}); err != nil {
		slog.Error("publish check", "err", err)
	}
	return res
}

// Probe performs a single request.
func (c *Checker) Probe(ctx context.Context, m store.Monitor, region string) store.Check {
	res := store.Check{Time: time.Now().UTC(), MonitorID: m.ID, Region: region}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(m.TimeoutMs)*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, m.Method, m.URL, nil)
	if err != nil {
		res.Error = "bad request"
		return res
	}
	req.Header.Set("User-Agent", "PulseMonitor/1.0")
	req.Header.Set("X-Pulse-Region", region)

	start := time.Now()
	resp, err := c.client.Do(req)
	res.LatencyMs = math.Round(float64(time.Since(start).Microseconds())/10) / 100
	if err != nil {
		res.Error = classify(err)
		return res
	}
	defer resp.Body.Close()
	_, _ = io.CopyN(io.Discard, resp.Body, 64<<10) // lets the connection be reused
	res.StatusCode = resp.StatusCode
	res.OK = resp.StatusCode == m.ExpectedStatus
	if !res.OK {
		res.Error = "unexpected status"
	}
	return res
}

// classify returns a short stable reason. Raw errors would expose internal
// addresses to users.
func classify(err error) string {
	var dns *net.DNSError
	switch {
	case errors.Is(err, netguard.ErrBlocked):
		return "address not allowed"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	case errors.As(err, &dns):
		return "dns error"
	}
	return "connection failed"
}

// write saves results in batches: one COPY is far cheaper than many INSERTs.
func (c *Checker) write(results <-chan store.Check) {
	const maxBatch = 500
	batch := make([]store.Check, 0, maxBatch)
	flush := func() {
		if len(batch) == 0 {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := c.db.InsertChecks(ctx, batch); err != nil {
			// A deleted monitor breaks the foreign key for the whole batch,
			// so fall back to saving rows one by one.
			for i := range batch {
				if err := c.db.InsertChecks(ctx, batch[i:i+1]); err != nil {
					slog.Warn("check lost", "monitor", batch[i].MonitorID, "err", err)
				}
			}
		}
		batch = batch[:0]
	}
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case r, ok := <-results:
			if !ok {
				flush()
				return
			}
			if batch = append(batch, r); len(batch) == maxBatch {
				flush()
			}
		case <-tick.C:
			flush()
		}
	}
}
