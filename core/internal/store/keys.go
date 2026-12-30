package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"pulse/core/internal/auth"
)

type Key struct {
	ID         int64      `json:"id"`
	Name       string     `json:"name"`
	ReadOnly   bool       `json:"readOnly"`
	CreatedAt  time.Time  `json:"createdAt"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	LastUsedAt *time.Time `json:"lastUsedAt"`
}

const keyColumns = `id, name, read_only, created_at, expires_at, last_used_at`

func (s *Store) Keys(ctx context.Context, userID int64) ([]Key, error) {
	rows, _ := s.pool.Query(ctx, `SELECT `+keyColumns+` FROM api_keys WHERE user_id = $1 AND expires_at > now() ORDER BY id`, userID)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Key])
}

// CreateKey refuses the key that would be one too many. It also throws away keys that have ended.
func (s *Store) CreateKey(ctx context.Context, u User, name string, readOnly bool, hash []byte, ttl time.Duration, most int) (Key, error) {
	var k Key
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// The row of the user is the lock: two requests at once cannot both take the last place.
		if _, err := tx.Exec(ctx, `SELECT FROM users WHERE id = $1 FOR UPDATE`, u.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM api_keys WHERE expires_at < now()`); err != nil {
			return err
		}
		rows, _ := tx.Query(ctx, `INSERT INTO api_keys (user_id, name, token_hash, read_only, expires_at)
			SELECT $1, $2, $3, $4, now() + $5::interval WHERE (SELECT count(*) FROM api_keys WHERE user_id = $1) < $6
			RETURNING `+keyColumns, u.ID, name, hash, readOnly, ttl, most)
		var err error
		if k, err = one(pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[Key])); err != nil {
			return err
		}
		return audit(ctx, tx, u.Email, "create", "key", k.ID, map[string]any{"name": name, "readOnly": readOnly})
	})
	return k, err
}

func (s *Store) DeleteKey(ctx context.Context, u User, id int64) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM api_keys WHERE id = $1 AND user_id = $2`, id, u.ID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return audit(ctx, tx, u.Email, "delete", "key", id, map[string]any{})
	})
}

// UserByKey gives the owner with the rights of the key. A key is never an administrator:
// if it leaks, nobody can make users or read the addresses of webhooks with it.
func (s *Store) UserByKey(ctx context.Context, hash []byte) (User, error) {
	var u User
	var readOnly bool
	err := s.pool.QueryRow(ctx, `UPDATE api_keys k SET last_used_at = now() FROM users u
		WHERE u.id = k.user_id AND k.token_hash = $1 AND k.expires_at > now()
		RETURNING u.id, u.email, u.role, u.created_at, k.read_only`, hash).Scan(&u.ID, &u.Email, &u.Role, &u.CreatedAt, &readOnly)
	if readOnly {
		u.Role = auth.Viewer
	} else if u.Role == auth.Admin {
		u.Role = auth.Editor
	}
	return one(u, err)
}
