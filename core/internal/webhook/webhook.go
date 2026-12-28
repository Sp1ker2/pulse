// Package webhook tells other systems about incidents. Messages wait in the
// database, see store/webhooks.go, and are sent at least once: a receiver must
// be ready to see the same webhook-id twice.
package webhook

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"pulse/core/internal/netguard"
	"pulse/core/internal/store"
)

const (
	senders = 16
	timeout = 10 * time.Second
	lease   = time.Minute // must be longer than one attempt
	keep    = 30 * 24 * time.Hour
	prefix  = "whsec_"
)

// pauses before the next attempts: about a day in all, then the message fails.
var pauses = []time.Duration{5 * time.Second, 30 * time.Second, 5 * time.Minute, 30 * time.Minute, 2 * time.Hour, 6 * time.Hour, 14 * time.Hour}

type Store interface {
	ClaimDeliveries(ctx context.Context, limit int, lease time.Duration) ([]store.Outgoing, error)
	FinishDelivery(context.Context, store.Outgoing, store.Outcome) error
	DeleteOldDeliveries(ctx context.Context, age time.Duration) error
}

type Sender struct {
	db     Store
	client *http.Client
	now    func() time.Time
}

// New needs a guarded client: addresses are typed in by people.
func New(db Store, client *http.Client) *Sender {
	return &Sender{db, client, time.Now}
}

func NewSecret() string {
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	return prefix + base64.StdEncoding.EncodeToString(key)
}

// Sign makes the signature of standardwebhooks.com, so receivers can check it
// with a ready library. The time is signed too: an old request cannot be replayed.
func Sign(secret, id string, at time.Time, body []byte) (string, error) {
	key, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(secret, prefix))
	if err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, key)
	fmt.Fprintf(mac, "%s.%d.%s", id, at.Unix(), body)
	return "v1," + base64.StdEncoding.EncodeToString(mac.Sum(nil)), nil
}

// Run sends until ctx is cancelled and then lets the started attempts finish.
func (s *Sender) Run(ctx context.Context) {
	var wg sync.WaitGroup
	defer wg.Wait()
	free := make(chan struct{}, senders)
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var cleaned time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		if time.Since(cleaned) > time.Hour {
			cleaned = time.Now()
			if err := s.db.DeleteOldDeliveries(ctx, keep); err != nil && ctx.Err() == nil {
				slog.Error("clean deliveries", "err", err)
			}
		}
		room := senders - len(free)
		if room == 0 {
			continue
		}
		batch, err := s.db.ClaimDeliveries(ctx, room, lease)
		if err != nil && ctx.Err() == nil {
			slog.Error("claim deliveries", "err", err)
		}
		for _, m := range batch {
			free <- struct{}{}
			wg.Go(func() {
				defer func() { <-free }()
				s.deliver(context.WithoutCancel(ctx), m)
			})
		}
	}
}

func (s *Sender) deliver(ctx context.Context, m store.Outgoing) {
	code, err := s.send(ctx, m)
	out := judge(m.Attempt, code, err)
	if out.Error != "" {
		// Not the address and not err, which has it inside: it may hold a password.
		slog.Warn("webhook", "webhook", m.WebhookID, "delivery", m.ID, "attempt", m.Attempt, "reason", out.Error)
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if err := s.db.FinishDelivery(ctx, m, out); err != nil {
		slog.Error("save delivery", "delivery", m.ID, "err", err) // sent again after the lease
	}
}

func (s *Sender) send(ctx context.Context, m store.Outgoing) (code int, err error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.URL, bytes.NewReader(m.Body))
	if err != nil {
		return 0, err
	}
	id, at := fmt.Sprintf("msg_%d", m.ID), s.now()
	signature, err := Sign(m.Secret, id, at, m.Body)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Pulse-Webhooks/1")
	req.Header.Set("webhook-id", id)
	req.Header.Set("webhook-timestamp", strconv.FormatInt(at.Unix(), 10))
	req.Header.Set("webhook-signature", signature)
	resp, err := s.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	// The answer is never shown: it could be a page somebody must not see.
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	return resp.StatusCode, nil
}

func judge(attempt, code int, err error) store.Outcome {
	if err == nil && code >= 200 && code < 300 {
		return store.Outcome{Status: "delivered"}
	}
	out := store.Outcome{Status: "failed", Error: reason(code, err), Gone: code == http.StatusGone}
	if !out.Gone && attempt <= len(pauses) {
		out.Status, out.Wait = "pending", pauses[attempt-1]
	}
	return out
}

func reason(code int, err error) string {
	var dns *net.DNSError
	var slow net.Error
	switch {
	case err == nil:
		return "status " + strconv.Itoa(code)
	case errors.Is(err, netguard.ErrBlocked):
		return "address not allowed"
	case errors.As(err, &dns):
		return "dns error"
	case errors.As(err, &slow) && slow.Timeout():
		return "timeout"
	}
	return "connection failed"
}
