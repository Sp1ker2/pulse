package store

import (
	"errors"
	"os"
	"slices"
	"sync"
	"testing"
	"time"
)

// Integration test: needs an empty TimescaleDB in TEST_DATABASE_URL.
func TestIncidentLifecycle(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := t.Context()
	db, err := Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for range 2 { // the second run must be a no-op
		if err := db.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	m, err := db.CreateMonitor(ctx, "test", MonitorInput{Name: "m", URL: "https://example.com", Method: "GET",
		IntervalS: 10, TimeoutMs: 1000, ExpectedStatus: 200, Regions: []string{"fra"}, Enabled: true}, nil)
	if err != nil {
		t.Fatal(err)
	}

	// The same anomaly delivered many times at once opens one incident.
	var wg sync.WaitGroup
	var mu sync.Mutex
	var opened []Incident
	for range 10 {
		wg.Go(func() {
			inc, err := db.OpenIncident(ctx, Anomaly{MonitorID: m.ID, Kind: "down", Regions: []string{"fra"}, At: time.Now()})
			if err != nil {
				t.Error(err)
			}
			if inc != nil {
				mu.Lock()
				opened = append(opened, *inc)
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if len(opened) != 1 {
		t.Fatalf("opened %d incidents, want 1", len(opened))
	}
	id := opened[0].ID

	if _, err := db.SetIncidentStatus(ctx, "test", id, "acknowledged"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.SetIncidentStatus(ctx, "test", id, "acknowledged"); !errors.Is(err, ErrConflict) {
		t.Errorf("second ack: %v, want ErrConflict", err)
	}
	inc, err := db.ResolveByDetector(ctx, m.ID, "down")
	if err != nil || inc == nil || inc.ResolvedAt == nil {
		t.Fatalf("resolve: %+v, %v", inc, err)
	}
	if inc, err := db.ResolveByDetector(ctx, m.ID, "down"); err != nil || inc != nil {
		t.Errorf("second resolve: %+v, %v", inc, err)
	}
	if ev, err := db.IncidentEvents(ctx, id); err != nil || len(ev) != 3 {
		t.Errorf("events: %d, %v, want 3", len(ev), err)
	}

	now := time.Now().UTC()
	if err := db.InsertChecks(ctx, []Check{
		{Time: now, MonitorID: m.ID, Region: "fra", OK: true, StatusCode: 200, LatencyMs: 100},
		{Time: now.Add(-time.Second), MonitorID: m.ID, Region: "fra", OK: false, StatusCode: 503, LatencyMs: 5},
	}); err != nil {
		t.Fatal(err)
	}
	sums, err := db.Summaries(ctx)
	if err != nil || len(sums) != 1 || sums[0].State != "up" || sums[0].Uptime != 50 {
		t.Errorf("summary: %+v, %v", sums, err)
	}
	points, err := db.Series(ctx, m.ID, time.Minute, time.Minute)
	if err != nil || len(points) == 0 {
		t.Errorf("series: %+v, %v", points, err)
	}
	if err := db.DeleteMonitor(ctx, "test", m.ID); err != nil {
		t.Fatal(err)
	}
	log, err := db.Audit(ctx, 0, 100)
	log = slices.DeleteFunc(log, func(e AuditEntry) bool { return e.Actor != "test" }) // other tests write there too
	if err != nil || len(log) != 3 {
		t.Errorf("audit: %d entries, %v, want 3", len(log), err)
	}
}
