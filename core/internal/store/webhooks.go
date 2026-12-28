package store

import (
	"context"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5"
)

type Webhook struct {
	ID        int64     `json:"id"`
	URL       string    `json:"url"`
	Enabled   bool      `json:"enabled"`
	CreatedAt time.Time `json:"createdAt"`
}

type Delivery struct {
	ID        int64     `json:"id"`
	Type      string    `json:"type"`
	Status    string    `json:"status"`
	Attempts  int       `json:"attempts"`
	NextAt    time.Time `json:"nextAt"`
	Error     string    `json:"error"`
	CreatedAt time.Time `json:"createdAt"`
}

const webhookColumns = `id, url, enabled, created_at`

func (s *Store) Webhooks(ctx context.Context) ([]Webhook, error) {
	rows, _ := s.pool.Query(ctx, `SELECT `+webhookColumns+` FROM webhooks ORDER BY id`)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Webhook])
}

func (s *Store) CreateWebhook(ctx context.Context, actor, url, secret string) (Webhook, error) {
	return s.changeWebhook(ctx, actor, "create", `INSERT INTO webhooks (url, secret) VALUES ($1, $2) RETURNING `+webhookColumns, url, secret)
}

func (s *Store) EnableWebhook(ctx context.Context, actor string, id int64, enabled bool) (Webhook, error) {
	action := "disable"
	if enabled {
		action = "enable"
	}
	return s.changeWebhook(ctx, actor, action, `UPDATE webhooks SET enabled = $2 WHERE id = $1 RETURNING `+webhookColumns, id, enabled)
}

func (s *Store) DeleteWebhook(ctx context.Context, actor string, id int64) error {
	_, err := s.changeWebhook(ctx, actor, "delete", `DELETE FROM webhooks WHERE id = $1 RETURNING `+webhookColumns, id)
	return err
}

func (s *Store) changeWebhook(ctx context.Context, actor, action, sql string, args ...any) (w Webhook, err error) {
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		rows, _ := tx.Query(ctx, sql, args...)
		if w, err = one(pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[Webhook])); err != nil {
			return err
		}
		// Addresses of webhooks often have a password inside: not for the journal.
		return audit(ctx, tx, actor, action, "webhook", w.ID, map[string]any{})
	})
	return w, err
}

// message is the body of a webhook, as in standardwebhooks.com.
type message struct {
	Type      string    `json:"type"`
	Timestamp time.Time `json:"timestamp"`
	Data      any       `json:"data"`
}

// enqueue leaves a message for every webhook that is on.
func enqueue(ctx context.Context, tx pgx.Tx, inc Incident) error {
	kind := "incident." + inc.Status
	body, err := json.Marshal(message{kind, time.Now().UTC(), inc})
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO deliveries (webhook_id, type, payload) SELECT id, $1, $2 FROM webhooks WHERE enabled`, kind, body)
	return err
}

func (s *Store) TestWebhook(ctx context.Context, id int64) error {
	body, err := json.Marshal(message{"test", time.Now().UTC(), map[string]string{"text": "Pulse"}})
	if err != nil {
		return err
	}
	tag, err := s.pool.Exec(ctx, `INSERT INTO deliveries (webhook_id, type, payload) SELECT id, 'test', $2 FROM webhooks WHERE id = $1 AND enabled`, id, body)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (s *Store) Deliveries(ctx context.Context, webhook int64, limit int) ([]Delivery, error) {
	rows, _ := s.pool.Query(ctx, `SELECT id, type, status, attempts, next_at, error, created_at FROM deliveries
		WHERE webhook_id = $1 ORDER BY id DESC LIMIT $2`, webhook, limit)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Delivery])
}

// RetryDelivery gives a failed message all its attempts again.
func (s *Store) RetryDelivery(ctx context.Context, id int64) error {
	tag, err := s.pool.Exec(ctx, `UPDATE deliveries SET status = 'pending', attempts = 0, next_at = now() WHERE id = $1 AND status = 'failed'`, id)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrConflict
	}
	return err
}

// Outgoing is a message taken by one sender.
type Outgoing struct {
	ID        int64
	WebhookID int64
	Attempt   int
	URL       string
	Secret    string
	Body      []byte
}

// ClaimDeliveries takes messages whose time has come. SKIP LOCKED lets several
// replicas work side by side. If a sender dies, its messages are free again
// after the lease.
func (s *Store) ClaimDeliveries(ctx context.Context, limit int, lease time.Duration) ([]Outgoing, error) {
	rows, _ := s.pool.Query(ctx, `UPDATE deliveries d SET attempts = d.attempts + 1, next_at = now() + $2::interval
		FROM webhooks w WHERE w.id = d.webhook_id AND d.id IN (
			SELECT d.id FROM deliveries d JOIN webhooks w ON w.id = d.webhook_id
			WHERE d.status = 'pending' AND d.next_at <= now() AND w.enabled
			ORDER BY d.next_at LIMIT $1 FOR UPDATE OF d SKIP LOCKED)
		RETURNING d.id, d.webhook_id, d.attempts, w.url, w.secret, d.payload::text::bytea`, limit, lease)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Outgoing])
}

// Outcome is how an attempt has ended.
type Outcome struct {
	Status string // pending means one more attempt after Wait
	Wait   time.Duration
	Error  string
	Gone   bool // the receiver asks to send nothing more
}

// FinishDelivery does nothing if the lease has run out and somebody else has
// already taken the message.
func (s *Store) FinishDelivery(ctx context.Context, m Outgoing, o Outcome) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE deliveries SET status = $3, next_at = now() + $4::interval, error = $5
			WHERE id = $1 AND attempts = $2 AND status = 'pending'`, m.ID, m.Attempt, o.Status, o.Wait, o.Error)
		if err != nil || tag.RowsAffected() == 0 || !o.Gone {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE webhooks SET enabled = false WHERE id = $1`, m.WebhookID); err != nil {
			return err
		}
		return audit(ctx, tx, "system", "disable", "webhook", m.WebhookID, map[string]any{})
	})
}

func (s *Store) DeleteOldDeliveries(ctx context.Context, age time.Duration) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM deliveries WHERE created_at < now() - $1::interval`, age)
	return err
}
