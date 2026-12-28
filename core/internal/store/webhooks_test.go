package store

import (
	"encoding/json"
	"errors"
	"os"
	"sync"
	"testing"
	"time"
)

func TestMessagesAboutIncidents(t *testing.T) {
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
	if err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	hook, err := db.CreateWebhook(ctx, "test", "https://example.com/hook", "whsec_AAAA")
	must(err)
	off, err := db.CreateWebhook(ctx, "test", "https://example.com/off", "whsec_AAAA")
	must(err)
	_, err = db.EnableWebhook(ctx, "test", off.ID, false)
	must(err)
	m, err := db.CreateMonitor(ctx, "test", MonitorInput{Name: "m", URL: "https://example.com", Method: "GET",
		IntervalS: 10, TimeoutMs: 1000, ExpectedStatus: 200, Regions: []string{"fra"}, Enabled: true}, nil)
	must(err)

	// Every change leaves one message, a repeated one leaves none.
	for range 2 {
		_, err = db.OpenIncident(ctx, Anomaly{MonitorID: m.ID, Kind: "down", Regions: []string{"fra"}, At: time.Now()})
		must(err)
	}
	_, err = db.ResolveByDetector(ctx, m.ID, "down")
	must(err)
	must(db.DeleteMonitor(ctx, "test", m.ID)) // messages outlive the monitor
	list, err := db.Deliveries(ctx, hook.ID, 10)
	must(err)
	if len(list) != 2 || list[0].Type != "incident.resolved" || list[1].Type != "incident.open" {
		t.Fatalf("messages: %+v", list)
	}
	if list, _ := db.Deliveries(ctx, off.ID, 10); len(list) != 0 {
		t.Errorf("a webhook that is off got %d messages", len(list))
	}

	// Many senders at once: every message goes to one of them.
	var wg sync.WaitGroup
	var mu sync.Mutex
	var taken []Outgoing
	for range 8 {
		wg.Go(func() {
			got, err := db.ClaimDeliveries(ctx, 10, time.Minute)
			if err != nil {
				t.Error(err)
			}
			mu.Lock()
			taken = append(taken, got...)
			mu.Unlock()
		})
	}
	wg.Wait()
	if len(taken) != 2 || taken[0].ID == taken[1].ID || taken[0].Attempt != 1 || taken[0].URL != hook.URL {
		t.Fatalf("taken: %+v", taken)
	}
	var body struct {
		Type string
		Data Incident
	}
	if err := json.Unmarshal(taken[0].Body, &body); err != nil || body.Data.MonitorName != "m" || body.Type == "" {
		t.Errorf("body %s: %v", taken[0].Body, err)
	}

	// The first sender dies. Another takes over, and a late answer of the first changes nothing.
	first := taken[0]
	_, err = db.pool.Exec(ctx, `UPDATE deliveries SET next_at = now() - interval '1 second' WHERE id = $1`, first.ID)
	must(err)
	again, err := db.ClaimDeliveries(ctx, 10, time.Minute)
	must(err)
	if len(again) != 1 || again[0].ID != first.ID || again[0].Attempt != 2 {
		t.Fatalf("taken over: %+v", again)
	}
	must(db.FinishDelivery(ctx, first, Outcome{Status: "failed", Error: "late"}))
	must(db.FinishDelivery(ctx, again[0], Outcome{Status: "delivered"}))
	if err := db.RetryDelivery(ctx, first.ID); !errors.Is(err, ErrConflict) {
		t.Errorf("a delivered message is sent again: %v", err)
	}

	// "Gone" switches the webhook off; a failed message can be sent by hand.
	must(db.FinishDelivery(ctx, taken[1], Outcome{Status: "failed", Error: "status 410", Gone: true}))
	if err := db.TestWebhook(ctx, hook.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("the webhook is still on: %v", err)
	}
	must(db.RetryDelivery(ctx, taken[1].ID))
	if got, _ := db.ClaimDeliveries(ctx, 10, time.Minute); len(got) != 0 {
		t.Errorf("sent to a webhook that is off: %+v", got)
	}
	_, err = db.EnableWebhook(ctx, "test", hook.ID, true)
	must(err)
	if got, _ := db.ClaimDeliveries(ctx, 10, time.Minute); len(got) != 1 || got[0].Attempt != 1 {
		t.Errorf("sent by hand: %+v", got)
	}
	must(db.DeleteOldDeliveries(ctx, -time.Minute))
	if list, _ := db.Deliveries(ctx, hook.ID, 10); len(list) != 0 {
		t.Errorf("%d old messages are kept", len(list))
	}
	must(db.DeleteWebhook(ctx, "test", hook.ID))
	must(db.DeleteWebhook(ctx, "test", off.ID))
}
