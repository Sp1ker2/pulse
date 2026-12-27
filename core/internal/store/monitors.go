package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

type MonitorInput struct {
	Name           string   `json:"name"`
	URL            string   `json:"url"`
	Method         string   `json:"method"`
	IntervalS      int      `json:"intervalS"`
	TimeoutMs      int      `json:"timeoutMs"`
	ExpectedStatus int      `json:"expectedStatus"`
	Regions        []string `json:"regions"`
	Enabled        bool     `json:"enabled"`
	IsPublic       bool     `json:"isPublic"`
}

type Monitor struct {
	ID int64 `json:"id"`
	MonitorInput
	DemoService *string   `json:"demoService"`
	CreatedAt   time.Time `json:"createdAt"`
}

const monitorCols = `id, name, url, method, interval_s, timeout_ms, expected_status, regions, enabled, is_public, demo_service, created_at`

func scanMonitor(row pgx.CollectableRow) (m Monitor, err error) {
	err = row.Scan(&m.ID, &m.Name, &m.URL, &m.Method, &m.IntervalS, &m.TimeoutMs, &m.ExpectedStatus,
		&m.Regions, &m.Enabled, &m.IsPublic, &m.DemoService, &m.CreatedAt)
	return
}

func (s *Store) Monitors(ctx context.Context) ([]Monitor, error) {
	rows, _ := s.pool.Query(ctx, `SELECT `+monitorCols+` FROM monitors ORDER BY id`)
	return pgx.CollectRows(rows, scanMonitor)
}

func (s *Store) Monitor(ctx context.Context, id int64) (Monitor, error) {
	rows, _ := s.pool.Query(ctx, `SELECT `+monitorCols+` FROM monitors WHERE id = $1`, id)
	return one(pgx.CollectExactlyOneRow(rows, scanMonitor))
}

func (s *Store) CreateMonitor(ctx context.Context, actor string, in MonitorInput, demoService *string) (Monitor, error) {
	var m Monitor
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		rows, _ := tx.Query(ctx, `INSERT INTO monitors
			(name, url, method, interval_s, timeout_ms, expected_status, regions, enabled, is_public, demo_service)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING `+monitorCols,
			in.Name, in.URL, in.Method, in.IntervalS, in.TimeoutMs, in.ExpectedStatus, in.Regions, in.Enabled, in.IsPublic, demoService)
		var err error
		if m, err = one(pgx.CollectExactlyOneRow(rows, scanMonitor)); err != nil {
			return err
		}
		return audit(ctx, tx, actor, "create", "monitor", m.ID, map[string]any{"name": in.Name, "url": in.URL})
	})
	return m, err
}

func (s *Store) UpdateMonitor(ctx context.Context, actor string, id int64, in MonitorInput) (Monitor, error) {
	var m Monitor
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		rows, _ := tx.Query(ctx, `UPDATE monitors SET name=$2, url=$3, method=$4, interval_s=$5, timeout_ms=$6,
			expected_status=$7, regions=$8, enabled=$9, is_public=$10 WHERE id=$1 RETURNING `+monitorCols,
			id, in.Name, in.URL, in.Method, in.IntervalS, in.TimeoutMs, in.ExpectedStatus, in.Regions, in.Enabled, in.IsPublic)
		var err error
		if m, err = one(pgx.CollectExactlyOneRow(rows, scanMonitor)); err != nil {
			return err
		}
		return audit(ctx, tx, actor, "update", "monitor", id, map[string]any{"name": in.Name, "enabled": in.Enabled})
	})
	return m, err
}

func (s *Store) DeleteMonitor(ctx context.Context, actor string, id int64) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var name string
		err := tx.QueryRow(ctx, `DELETE FROM monitors WHERE id=$1 RETURNING name`, id).Scan(&name)
		if _, err = one(name, err); err != nil {
			return err
		}
		return audit(ctx, tx, actor, "delete", "monitor", id, map[string]any{"name": name})
	})
}

type Check struct {
	Time       time.Time `json:"time"`
	MonitorID  int64     `json:"monitorId"`
	Region     string    `json:"region"`
	OK         bool      `json:"ok"`
	StatusCode int       `json:"statusCode"`
	LatencyMs  float64   `json:"latencyMs"`
	Error      string    `json:"error"`
}

func (s *Store) InsertChecks(ctx context.Context, checks []Check) error {
	_, err := s.pool.CopyFrom(ctx, pgx.Identifier{"checks"},
		[]string{"time", "monitor_id", "region", "ok", "status_code", "latency_ms", "error"},
		pgx.CopyFromSlice(len(checks), func(i int) ([]any, error) {
			c := checks[i]
			return []any{c.Time, c.MonitorID, c.Region, c.OK, c.StatusCode, c.LatencyMs, c.Error}, nil
		}))
	return err
}

// RefreshRollup is needed once, after the demo history is backfilled.
func (s *Store) RefreshRollup(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, `CALL refresh_continuous_aggregate('checks_1m', now() - INTERVAL '2 days', now() - INTERVAL '1 minute')`)
	return err
}

type Bar struct {
	At    time.Time `json:"at"`
	Total int64     `json:"total"`
	OK    int64     `json:"ok"`
}

type Summary struct {
	Monitor
	State  string  `json:"state"` // up, degraded, down, paused, pending
	Uptime float64 `json:"uptime"`
	Latest []Check `json:"latest"`
	Bars   []Bar   `json:"bars"`
}

// Summaries returns monitors with their state, last check per region and
// availability for the last 24 hours in 30 minute bars.
func (s *Store) Summaries(ctx context.Context) ([]Summary, error) {
	monitors, err := s.Monitors(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Summary, len(monitors))
	index := make(map[int64]*Summary, len(monitors))
	for i, m := range monitors {
		out[i] = Summary{Monitor: m, State: "pending", Latest: []Check{}, Bars: []Bar{}}
		index[m.ID] = &out[i]
	}

	rows, _ := s.pool.Query(ctx, `
		SELECT c.time, m.id, r.region, c.ok, c.status_code, c.latency_ms, c.error
		FROM monitors m CROSS JOIN unnest(m.regions) AS r(region)
		CROSS JOIN LATERAL (
			SELECT * FROM checks WHERE monitor_id = m.id AND region = r.region
			AND time > now() - INTERVAL '2 hours' ORDER BY time DESC LIMIT 1) c`)
	latest, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Check])
	if err != nil {
		return nil, err
	}
	for _, c := range latest {
		if sum := index[c.MonitorID]; sum != nil {
			sum.Latest = append(sum.Latest, c)
			sum.State = "up"
		}
	}

	rows, _ = s.pool.Query(ctx, `
		SELECT monitor_id, time_bucket('30 minutes', bucket) AS at, sum(total)::bigint, sum(ok_count)::bigint
		FROM checks_1m WHERE bucket > now() - INTERVAL '24 hours' GROUP BY 1, 2 ORDER BY 2`)
	var id int64
	var bar Bar
	if _, err = pgx.ForEachRow(rows, []any{&id, &bar.At, &bar.Total, &bar.OK}, func() error {
		if sum := index[id]; sum != nil {
			sum.Bars = append(sum.Bars, bar)
		}
		return nil
	}); err != nil {
		return nil, err
	}

	rows, _ = s.pool.Query(ctx, `SELECT monitor_id, bool_or(kind = 'down') FROM incidents WHERE status <> 'resolved' GROUP BY 1`)
	var down bool
	if _, err = pgx.ForEachRow(rows, []any{&id, &down}, func() error {
		if sum := index[id]; sum != nil {
			sum.State = "degraded"
			if down {
				sum.State = "down"
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}

	for i := range out {
		var total, ok int64
		for _, b := range out[i].Bars {
			total += b.Total
			ok += b.OK
		}
		if total > 0 {
			out[i].Uptime = float64(ok) / float64(total) * 100
		}
		if !out[i].Enabled {
			out[i].State = "paused"
		}
	}
	return out, nil
}

type Point struct {
	At     time.Time `json:"at"`
	P50    *float64  `json:"p50"`
	P95    *float64  `json:"p95"`
	Total  int64     `json:"total"`
	Errors int64     `json:"errors"`
}

// Series aggregates latency of successful checks and counts failures.
func (s *Store) Series(ctx context.Context, id int64, span, step time.Duration) ([]Point, error) {
	rows, _ := s.pool.Query(ctx, `
		SELECT time_bucket($2::interval, time) AS at,
		       percentile_cont(0.5)  WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE ok),
		       percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE ok),
		       count(*), count(*) FILTER (WHERE NOT ok)
		FROM checks WHERE monitor_id = $1 AND time > now() - $3::interval
		GROUP BY 1 ORDER BY 1`, id, step, span)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Point])
}
