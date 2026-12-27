package checker

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"pulse/core/internal/events"
	"pulse/core/internal/store"
)

type fake struct {
	mu        sync.Mutex
	monitors  []store.Monitor
	saved     []store.Check
	published int
}

func (f *fake) Monitors(context.Context) ([]store.Monitor, error) { return f.monitors, nil }
func (f *fake) InsertChecks(_ context.Context, c []store.Check) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.saved = append(f.saved, c...)
	return nil
}
func (f *fake) PublishCheck(context.Context, events.CheckEvent) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.published++
	return nil
}

func monitor(url string) store.Monitor {
	return store.Monitor{ID: 1, MonitorInput: store.MonitorInput{
		URL: url, Method: "GET", IntervalS: 60, TimeoutMs: 200, ExpectedStatus: 200, Regions: []string{"fra", "nyc"}, Enabled: true}}
}

func TestProbe(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/slow":
			time.Sleep(400 * time.Millisecond)
		case "/fail":
			w.WriteHeader(503)
		case "/redirect":
			http.Redirect(w, r, "/", http.StatusFound)
		}
	}))
	defer srv.Close()
	c := New(&fake{}, &fake{}, srv.Client(), 1)
	for path, want := range map[string]string{"/": "", "/fail": "unexpected status", "/slow": "timeout"} {
		res := c.Probe(t.Context(), monitor(srv.URL+path), "fra")
		if res.Error != want || res.OK != (want == "") {
			t.Errorf("%s: got ok=%v error=%q, want %q", path, res.OK, res.Error, want)
		}
	}
}

func TestRetryHidesSingleFailure(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1) == 1 {
			w.WriteHeader(502)
		}
	}))
	defer srv.Close()
	c := New(&fake{}, &fake{}, srv.Client(), 1)
	if res := c.process(t.Context(), job{monitor(srv.URL), "fra"}); !res.OK || calls.Load() != 2 {
		t.Fatalf("ok=%v after %d calls", res.OK, calls.Load())
	}
}

// Checks already running at shutdown must finish and reach the database.
func TestShutdownKeepsRunningChecks(t *testing.T) {
	started := make(chan struct{}, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		started <- struct{}{}
		time.Sleep(100 * time.Millisecond)
	}))
	defer srv.Close()
	f := &fake{monitors: []store.Monitor{monitor(srv.URL)}}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { New(f, f, srv.Client(), 4).Run(ctx); close(done) }()
	<-started
	<-started
	cancel()
	<-done
	if len(f.saved) != 2 || f.published != 2 || !f.saved[0].OK {
		t.Fatalf("saved %d, published %d, want 2 and 2", len(f.saved), f.published)
	}
}

func TestNextRun(t *testing.T) {
	start := time.Now()
	if got := nextRun(start, start.Add(200*time.Millisecond), 3*time.Second); !got.Equal(start.Add(3 * time.Second)) {
		t.Errorf("interval drifts: %v", got.Sub(start))
	}
	late := start.Add(time.Minute)
	if got := nextRun(start, late, 3*time.Second); !got.Equal(late.Add(3 * time.Second)) {
		t.Errorf("burst after a pause: %v", got.Sub(late))
	}
}
