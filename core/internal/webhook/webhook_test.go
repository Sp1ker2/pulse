package webhook

import (
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"pulse/core/internal/netguard"
	"pulse/core/internal/store"
)

// The example from the specification at standardwebhooks.com.
// Everybody may know this key. It is in two parts, so that scanners do not take it for a lost one.
func TestSignatureFollowsTheStandard(t *testing.T) {
	got, err := Sign(prefix+"MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", time.Unix(1614265330, 0), []byte(`{"test": 2432232314}`))
	if want := "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE="; got != want || err != nil {
		t.Errorf("got %s, %v, want %s", got, err, want)
	}
}

type memory struct {
	mu   sync.Mutex
	wait []store.Outgoing
	done chan store.Outcome
}

func (m *memory) ClaimDeliveries(_ context.Context, limit int, _ time.Duration) ([]store.Outgoing, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := min(limit, len(m.wait))
	batch := m.wait[:n]
	m.wait = m.wait[n:]
	return batch, nil
}
func (m *memory) FinishDelivery(_ context.Context, _ store.Outgoing, o store.Outcome) error {
	m.done <- o
	return nil
}
func (m *memory) DeleteOldDeliveries(context.Context, time.Duration) error { return nil }

func deliver(t *testing.T, attempt int, allowed bool, h http.HandlerFunc) store.Outcome {
	t.Helper()
	srv := httptest.NewServer(h)
	defer srv.Close()
	var hosts []string
	if allowed {
		hosts = []string{srv.Listener.Addr().String()}
	}
	db := &memory{done: make(chan store.Outcome, 1)}
	New(db, netguard.NewClient(hosts)).deliver(t.Context(), store.Outgoing{ID: 7, Attempt: attempt, URL: srv.URL, Secret: NewSecret(), Body: []byte(`{"a":1}`)})
	return <-db.done
}

func TestRequestCanBeChecked(t *testing.T) {
	secret := NewSecret()
	if key, err := base64.StdEncoding.DecodeString(secret[len(prefix):]); err != nil || len(key) != 32 {
		t.Fatalf("a bad secret %q", secret)
	}
	db := &memory{done: make(chan store.Outcome, 1)}
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		at, _ := strconv.ParseInt(r.Header.Get("webhook-timestamp"), 10, 64)
		want, _ := Sign(secret, "msg_7", time.Unix(at, 0), body)
		if r.Method != "POST" || string(body) != `{"a":1}` || r.Header.Get("webhook-id") != "msg_7" || r.Header.Get("webhook-signature") != want {
			t.Errorf("%s %q %v", r.Method, body, r.Header)
		}
	}))
	defer srv.Close()
	New(db, srv.Client()).deliver(t.Context(), store.Outgoing{ID: 7, Attempt: 1, URL: srv.URL, Secret: secret, Body: []byte(`{"a":1}`)})
	if o := <-db.done; o.Status != "delivered" {
		t.Errorf("%+v", o)
	}
}

func TestOutcomes(t *testing.T) {
	answer := func(code int) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", "http://169.254.169.254/")
			w.WriteHeader(code)
		}
	}
	for name, c := range map[string]struct {
		attempt int
		allowed bool
		code    int
		want    store.Outcome
	}{
		"accepted":         {1, true, 204, store.Outcome{Status: "delivered"}},
		"broken":           {1, true, 500, store.Outcome{Status: "pending", Wait: pauses[0], Error: "status 500"}},
		"redirect":         {2, true, 302, store.Outcome{Status: "pending", Wait: pauses[1], Error: "status 302"}},
		"last attempt":     {len(pauses) + 1, true, 500, store.Outcome{Status: "failed", Error: "status 500"}},
		"not wanted":       {1, true, 410, store.Outcome{Status: "failed", Error: "status 410", Gone: true}},
		"internal address": {1, false, 200, store.Outcome{Status: "pending", Wait: pauses[0], Error: "address not allowed"}},
	} {
		if got := deliver(t, c.attempt, c.allowed, answer(c.code)); got != c.want {
			t.Errorf("%s: %+v, want %+v", name, got, c.want)
		}
	}
}

type silent struct{}

func (s *silent) RoundTrip(r *http.Request) (*http.Response, error) {
	<-r.Context().Done()
	return nil, r.Context().Err()
}

// Receivers that never answer must not hold the sender or stop its shutdown.
func TestSilentReceivers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		db := &memory{done: make(chan store.Outcome, 100), wait: make([]store.Outgoing, senders+4)}
		for i := range db.wait {
			db.wait[i] = store.Outgoing{Attempt: 1, URL: "http://example.com", Secret: NewSecret()}
		}
		ctx, stop := context.WithCancel(t.Context())
		finished := make(chan struct{})
		go func() {
			New(db, &http.Client{Transport: &silent{}}).Run(ctx)
			close(finished)
		}()
		time.Sleep(1500 * time.Millisecond)
		db.mu.Lock()
		if len(db.wait) != 4 {
			t.Errorf("%d messages wait, want 4: only so many are sent at once", len(db.wait))
		}
		db.mu.Unlock()
		time.Sleep(timeout + time.Second) // the rest have been taken by now
		stop()
		<-finished
		close(db.done)
		n := 0
		for o := range db.done {
			n++
			if o.Error != "timeout" || o.Status != "pending" {
				t.Errorf("%+v", o)
			}
		}
		if n != senders+4 {
			t.Errorf("%d finished, want %d", n, senders+4)
		}
	})
}
