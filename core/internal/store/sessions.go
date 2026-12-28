package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// CreateSession also throws away sessions that have ended.
func (s *Store) CreateSession(ctx context.Context, userID int64, hash []byte, ttl time.Duration) error {
	_, err := s.pool.Exec(ctx, `WITH old AS (DELETE FROM sessions WHERE expires_at < now())
		INSERT INTO sessions VALUES ($1, $2, now() + $3::interval)`, hash, userID, ttl)
	return err
}

// UserBySession reads the role each time, so a change of it works at once.
func (s *Store) UserBySession(ctx context.Context, hash []byte) (User, error) {
	rows, _ := s.pool.Query(ctx, `SELECT u.id, u.email, '', u.role, u.created_at FROM sessions s
		JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`, hash)
	return one(pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[User]))
}

func (s *Store) DeleteSession(ctx context.Context, hash []byte) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM sessions WHERE token_hash = $1`, hash)
	return err
}
