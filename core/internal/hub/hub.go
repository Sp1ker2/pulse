// Package hub fans live events out to browsers over WebSocket.
package hub

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const queueSize = 128

type client struct {
	queue chan []byte
	// Signed-in users also get events of private monitors. Empty for guests.
	session string
}

// Session is what lets a browser see private monitors, for as long as it lasts.
type Session struct {
	ID    string
	Alive func(context.Context) bool
}

type Hub struct {
	mu      sync.Mutex
	clients map[*client]struct{}
	done    chan struct{}
}

func New() *Hub { return &Hub{clients: map[*client]struct{}{}, done: make(chan struct{})} }

// Shutdown closes all connections: http.Server.Shutdown ignores hijacked ones.
func (h *Hub) Shutdown() { close(h.done) }

// Broadcast wraps data as {"type": kind, "data": ...} and never blocks: a
// client that cannot keep up is disconnected and reconnects with fresh state.
func (h *Hub) Broadcast(kind string, data []byte) {
	var meta struct {
		Public bool `json:"public"`
	}
	if json.Unmarshal(data, &meta) != nil {
		return
	}
	msg, err := json.Marshal(struct {
		Type string          `json:"type"`
		Data json.RawMessage `json:"data"`
	}{kind, data})
	if err != nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		if !meta.Public && c.session == "" {
			continue
		}
		select {
		case c.queue <- msg:
		default:
			delete(h.clients, c)
			close(c.queue)
		}
	}
}

// End disconnects the browsers of a session. They connect again as guests.
func (h *Hub) End(session string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		if session != "" && c.session == session {
			delete(h.clients, c)
			close(c.queue)
		}
	}
}

func (h *Hub) remove(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.clients[c]; ok {
		delete(h.clients, c)
		close(c.queue)
	}
}

func (h *Hub) Serve(w http.ResponseWriter, r *http.Request, session Session) {
	conn, err := websocket.Accept(w, r, nil) // rejects foreign origins by default
	if err != nil {
		return
	}
	defer conn.CloseNow()
	c := &client{queue: make(chan []byte, queueSize), session: session.ID}
	h.mu.Lock()
	h.clients[c] = struct{}{}
	h.mu.Unlock()
	defer h.remove(c)

	ctx := conn.CloseRead(context.WithoutCancel(r.Context()))
	// The session may have ended while the socket was being opened.
	if session.ID != "" && !session.Alive(ctx) {
		h.End(session.ID)
	}
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	for {
		var err error
		select {
		case <-ctx.Done():
			return
		case <-h.done:
			_ = conn.Close(websocket.StatusGoingAway, "shutting down")
			return
		case msg, ok := <-c.queue:
			if !ok {
				_ = conn.Close(websocket.StatusPolicyViolation, "connect again")
				return
			}
			writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = conn.Write(writeCtx, websocket.MessageText, msg)
			cancel()
		case <-ping.C:
			if session.ID != "" && !session.Alive(ctx) {
				h.End(session.ID) // it has expired, or the news of its end was lost
				continue
			}
			pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err = conn.Ping(pingCtx)
			cancel()
		}
		if err != nil {
			return
		}
	}
}
