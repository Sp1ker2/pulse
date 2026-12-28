package hub

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func add(h *Hub, session string) *client {
	c := &client{queue: make(chan []byte, queueSize), session: session}
	h.clients[c] = struct{}{}
	return c
}

func TestPrivateEventsNeedSession(t *testing.T) {
	h := New()
	guest, user := add(h, ""), add(h, "a")
	h.Broadcast("check", []byte(`{"public":false}`))
	h.Broadcast("check", []byte(`{"public":true}`))
	if len(guest.queue) != 1 || len(user.queue) != 2 {
		t.Fatalf("guest got %d, user got %d, want 1 and 2", len(guest.queue), len(user.queue))
	}
}

func TestSlowClientIsDropped(t *testing.T) {
	h := New()
	add(h, "a")
	for range queueSize + 1 {
		h.Broadcast("check", []byte(`{"public":true}`))
	}
	if len(h.clients) != 0 {
		t.Fatal("slow client is still connected")
	}
}

func TestLogoutEndsOnlyItsOwnStreams(t *testing.T) {
	h := New()
	guest, one, tab, other := add(h, ""), add(h, "a"), add(h, "a"), add(h, "b")
	h.End("")
	h.End("a")
	h.Broadcast("check", []byte(`{"public":false}`))
	for _, c := range []*client{one, tab} {
		if _, open := <-c.queue; open {
			t.Error("a private event came after logout")
		}
	}
	if len(h.clients) != 2 || len(other.queue) != 1 || len(guest.queue) != 0 {
		t.Errorf("%d clients left; the other user got %d events, the guest %d", len(h.clients), len(other.queue), len(guest.queue))
	}
}

func TestStreamOfEndedSessionIsClosed(t *testing.T) {
	h := New()
	var alive atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.Serve(w, r, Session{ID: "a", Alive: func(context.Context) bool { return alive.Load() }})
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	open := func() *websocket.Conn {
		conn, _, err := websocket.Dial(ctx, srv.URL, nil)
		if err != nil {
			t.Fatal(err)
		}
		return conn
	}
	closed := func(conn *websocket.Conn) {
		t.Helper()
		if _, _, err := conn.Read(ctx); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
			t.Errorf("the stream goes on: %v", err)
		}
	}
	closed(open()) // ended while the socket was being opened

	alive.Store(true)
	conn := open()
	for { // until the hub knows about it
		h.Broadcast("check", []byte(`{"public":false}`))
		h.mu.Lock()
		n := len(h.clients)
		h.mu.Unlock()
		if n == 1 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	h.Broadcast("check", []byte(`{"public":false}`))
	if _, _, err := conn.Read(ctx); err != nil {
		t.Fatal(err)
	}
	h.End("a")
	for {
		if _, _, err := conn.Read(ctx); err != nil {
			if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
				t.Error(err)
			}
			return
		}
	}
}
