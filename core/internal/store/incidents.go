package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

type Incident struct {
	ID          int64      `json:"id"`
	MonitorID   int64      `json:"monitorId"`
	MonitorName string     `json:"monitorName"`
	Public      bool       `json:"public"`
	Kind        string     `json:"kind"`
	Status      string     `json:"status"`
	Regions     []string   `json:"regions"`
	Value       float64    `json:"value"`
	Baseline    float64    `json:"baseline"`
	OpenedAt    time.Time  `json:"openedAt"`
	ResolvedAt  *time.Time `json:"resolvedAt"`
}

type IncidentEvent struct {
	At     time.Time `json:"at"`
	Status string    `json:"status"`
	Actor  string    `json:"actor"`
}

type Anomaly struct {
	MonitorID int64     `json:"monitorId"`
	Kind      string    `json:"kind"`
	Regions   []string  `json:"regions"`
	Value     float64   `json:"value"`
	Baseline  float64   `json:"baseline"`
	At        time.Time `json:"at"`
}

const incidentSelect = `SELECT i.id, i.monitor_id, m.name, m.is_public, i.kind, i.status, i.regions, i.value, i.baseline,
	i.opened_at, i.resolved_at FROM incidents i JOIN monitors m ON m.id = i.monitor_id `

type IncidentFilter struct {
	Status     string // empty means any; "active" means not resolved
	MonitorID  int64
	PublicOnly bool
	Before     int64
	Limit      int
}

func (s *Store) Incidents(ctx context.Context, f IncidentFilter) ([]Incident, error) {
	rows, _ := s.pool.Query(ctx, incidentSelect+`
		WHERE ($1 = '' OR i.status = $1 OR ($1 = 'active' AND i.status <> 'resolved'))
		  AND ($2 = 0 OR i.monitor_id = $2) AND (NOT $3 OR m.is_public) AND ($4 = 0 OR i.id < $4)
		ORDER BY i.id DESC LIMIT $5`, f.Status, f.MonitorID, f.PublicOnly, f.Before, f.Limit)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Incident])
}

func (s *Store) IncidentEvents(ctx context.Context, id int64) ([]IncidentEvent, error) {
	rows, _ := s.pool.Query(ctx, `SELECT at, status, actor FROM incident_events WHERE incident_id = $1 ORDER BY id`, id)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[IncidentEvent])
}

func incidentTx(ctx context.Context, tx pgx.Tx, id int64) (Incident, error) {
	rows, _ := tx.Query(ctx, incidentSelect+`WHERE i.id = $1`, id)
	return one(pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[Incident]))
}

func addEvent(ctx context.Context, tx pgx.Tx, id int64, status, actor string) error {
	_, err := tx.Exec(ctx, `INSERT INTO incident_events (incident_id, status, actor) VALUES ($1,$2,$3)`, id, status, actor)
	return err
}

const detector = "detector"

// OpenIncident is idempotent: it returns nil if such an incident is already
// active, or if the monitor was deleted or paused in the meantime.
func (s *Store) OpenIncident(ctx context.Context, a Anomaly) (*Incident, error) {
	var out *Incident
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var id int64
		err := tx.QueryRow(ctx, `INSERT INTO incidents (monitor_id, kind, regions, value, baseline, opened_at)
			SELECT id, $2, $3, $4, $5, $6 FROM monitors WHERE id = $1 AND enabled
			ON CONFLICT (monitor_id, kind) WHERE status <> 'resolved' DO NOTHING RETURNING id`,
			a.MonitorID, a.Kind, a.Regions, a.Value, a.Baseline, a.At).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := addEvent(ctx, tx, id, "open", detector); err != nil {
			return err
		}
		inc, err := incidentTx(ctx, tx, id)
		if err != nil {
			return err
		}
		out = &inc
		return enqueue(ctx, tx, inc)
	})
	return out, err
}

// ResolveByDetector closes the active incident, if there is one.
func (s *Store) ResolveByDetector(ctx context.Context, monitorID int64, kind string) (*Incident, error) {
	var id int64
	err := s.pool.QueryRow(ctx, `SELECT id FROM incidents WHERE monitor_id=$1 AND kind=$2 AND status <> 'resolved'`, monitorID, kind).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	inc, err := s.SetIncidentStatus(ctx, detector, id, "resolved")
	if errors.Is(err, ErrConflict) || errors.Is(err, ErrNotFound) {
		return nil, nil // a person closed it first
	}
	return &inc, err
}

// SetIncidentStatus allows open → acknowledged → resolved and open → resolved.
// The condition is part of UPDATE, so concurrent requests cannot both win.
func (s *Store) SetIncidentStatus(ctx context.Context, actor string, id int64, status string) (Incident, error) {
	var out Incident
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE incidents SET status = $2,
			resolved_at = CASE WHEN $2 = 'resolved' THEN now() END
			WHERE id = $1 AND (status = 'open' OR (status = 'acknowledged' AND $2 = 'resolved'))`, id, status)
		if err != nil {
			return err
		}
		if out, err = incidentTx(ctx, tx, id); err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrConflict
		}
		if err := addEvent(ctx, tx, id, status, actor); err != nil {
			return err
		}
		if err := enqueue(ctx, tx, out); err != nil {
			return err
		}
		if actor == detector {
			return nil
		}
		return audit(ctx, tx, actor, status, "incident", id, map[string]any{"monitor": out.MonitorName})
	})
	return out, err
}
