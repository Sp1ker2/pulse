package hub

import "testing"

func add(h *Hub, all bool) *client {
	c := &client{queue: make(chan []byte, queueSize), all: all}
	h.clients[c] = struct{}{}
	return c
}

func TestPrivateEventsNeedSession(t *testing.T) {
	h := New()
	guest, user := add(h, false), add(h, true)
	h.Broadcast("check", []byte(`{"public":false}`))
	h.Broadcast("check", []byte(`{"public":true}`))
	if len(guest.queue) != 1 || len(user.queue) != 2 {
		t.Fatalf("guest got %d, user got %d, want 1 and 2", len(guest.queue), len(user.queue))
	}
}

func TestSlowClientIsDropped(t *testing.T) {
	h := New()
	add(h, true)
	for range queueSize + 1 {
		h.Broadcast("check", []byte(`{"public":true}`))
	}
	if len(h.clients) != 0 {
		t.Fatal("slow client is still connected")
	}
}
