// Package events is the NATS JetStream side of the core: it publishes check
// results and consumes anomalies found by the analytics service.
package events

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"

	"pulse/core/internal/store"
)

const (
	SubjectCheck    = "checks.result"
	SubjectOpened   = "anomaly.opened"
	SubjectCleared  = "anomaly.cleared"
	SubjectIncident = "live.incident" // not persisted, only for open browsers
	SubjectLogout   = "live.logout"   // the hash of a session that has ended
)

// CheckEvent carries Public so that the hub can filter without a lookup.
type CheckEvent struct {
	store.Check
	Public bool `json:"public"`
}

type Bus struct {
	conn *nats.Conn
	js   jetstream.JetStream
}

func Connect(ctx context.Context, url string) (*Bus, error) {
	conn, err := nats.Connect(url, nats.Name("pulse-core"), nats.MaxReconnects(-1),
		nats.RetryOnFailedConnect(true), nats.ReconnectWait(time.Second))
	if err != nil {
		return nil, err
	}
	js, err := jetstream.New(conn, jetstream.WithPublishAsyncMaxPending(1024))
	if err != nil {
		return nil, err
	}
	for {
		_, err = js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
			Name:       "PULSE",
			Subjects:   []string{"checks.>", "anomaly.>"},
			MaxAge:     time.Hour,
			MaxBytes:   256 << 20,
			Duplicates: 2 * time.Minute,
		})
		if err == nil {
			return &Bus{conn, js}, nil
		}
		slog.Warn("waiting for nats", "err", err)
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

func (b *Bus) Close()          { _ = b.conn.Drain() }
func (b *Bus) Connected() bool { return b.conn.IsConnected() }

// PublishCheck sends a result with a dedup id and the current trace context.
func (b *Bus) PublishCheck(ctx context.Context, e CheckEvent) error {
	data, err := json.Marshal(e)
	if err != nil {
		return err
	}
	msg := &nats.Msg{Subject: SubjectCheck, Data: data, Header: nats.Header{}}
	otel.GetTextMapPropagator().Inject(ctx, propagation.HeaderCarrier(msg.Header))
	id := fmt.Sprintf("%d-%s-%d", e.MonitorID, e.Region, e.Time.UnixNano())
	_, err = b.js.PublishMsgAsync(msg, jetstream.WithMsgID(id))
	return err
}

func (b *Bus) PublishIncident(inc store.Incident) {
	data, err := json.Marshal(inc)
	if err == nil {
		err = b.conn.Publish(SubjectIncident, data)
	}
	if err != nil {
		slog.Error("publish incident", "err", err)
	}
}

// PublishLogout lets every replica close the streams of the session.
func (b *Bus) PublishLogout(session string) {
	if err := b.conn.Publish(SubjectLogout, []byte(session)); err != nil {
		slog.Error("publish logout", "err", err) // the hub also checks sessions itself
	}
}

// Live delivers raw messages to every replica, for its own browsers.
func (b *Bus) Live(subject string, fn func([]byte)) error {
	_, err := b.conn.Subscribe(subject, func(m *nats.Msg) { fn(m.Data) })
	return err
}

type IncidentStore interface {
	OpenIncident(context.Context, store.Anomaly) (*store.Incident, error)
	ResolveByDetector(context.Context, int64, string) (*store.Incident, error)
}

// ConsumeAnomalies turns anomalies into incidents. A message is acknowledged
// only after the database commit; redelivery is safe, see store.OpenIncident.
func (b *Bus) ConsumeAnomalies(ctx context.Context, db IncidentStore) (stop func(), err error) {
	consumer, err := b.js.CreateOrUpdateConsumer(ctx, "PULSE", jetstream.ConsumerConfig{
		Durable:       "core-incidents",
		FilterSubject: "anomaly.>",
		AckPolicy:     jetstream.AckExplicitPolicy,
		AckWait:       30 * time.Second,
		MaxAckPending: 1, // opened and cleared must be applied in order
	})
	if err != nil {
		return nil, err
	}
	cc, err := consumer.Consume(func(m jetstream.Msg) {
		var a store.Anomaly
		if err := json.Unmarshal(m.Data(), &a); err != nil {
			slog.Error("malformed anomaly dropped", "err", err)
			_ = m.Term()
			return
		}
		opCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		var inc *store.Incident
		var err error
		if m.Subject() == SubjectOpened {
			inc, err = db.OpenIncident(opCtx, a)
		} else {
			inc, err = db.ResolveByDetector(opCtx, a.MonitorID, a.Kind)
		}
		if err != nil {
			slog.Error("apply anomaly", "subject", m.Subject(), "err", err)
			_ = m.NakWithDelay(2 * time.Second)
			return
		}
		if inc != nil {
			slog.Info("incident", "id", inc.ID, "monitor", inc.MonitorName, "kind", inc.Kind, "status", inc.Status)
			b.PublishIncident(*inc)
		}
		_ = m.Ack()
	})
	if err != nil {
		return nil, err
	}
	return cc.Stop, nil
}
