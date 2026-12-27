// Package store is the PostgreSQL/TimescaleDB data layer.
package store

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"pulse/core/internal/auth"
)

var (
	ErrNotFound = errors.New("not found")
	ErrConflict = errors.New("conflict")
)

//go:embed migrations/*.sql
var migrations embed.FS

type Store struct{ pool *pgxpool.Pool }

func Open(ctx context.Context, url string) (*Store, error) {
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return &Store{pool}, nil
}

func (s *Store) Close()                         { s.pool.Close() }
func (s *Store) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

const (
	migrationLock = 7201
	leaderLock    = 7202
)

// Migrate applies pending migrations. The advisory lock lets several replicas
// start at the same time.
func (s *Store) Migrate(ctx context.Context) error {
	conn, err := s.pool.Acquire(ctx)
	if err != nil {
		return err
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock($1)`, migrationLock); err != nil {
		return err
	}
	defer conn.Exec(context.WithoutCancel(ctx), `SELECT pg_advisory_unlock($1)`, migrationLock)

	if _, err := conn.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)`); err != nil {
		return err
	}
	files, err := fs.Glob(migrations, "migrations/*.sql")
	if err != nil {
		return err
	}
	for _, name := range files {
		sql, err := migrations.ReadFile(name)
		if err != nil {
			return err
		}
		err = pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
			tag, err := tx.Exec(ctx, `INSERT INTO schema_migrations VALUES ($1) ON CONFLICT DO NOTHING`, name)
			if err != nil || tag.RowsAffected() == 0 {
				return err
			}
			_, err = tx.Exec(ctx, string(sql))
			return err
		})
		if err != nil {
			return fmt.Errorf("migration %s: %w", name, err)
		}
	}
	return nil
}

// AsLeader runs fn on one replica only: the one holding the advisory lock.
// PostgreSQL frees the lock when the connection dies, so another replica takes
// over. fn's context is cancelled if this connection is lost.
func (s *Store) AsLeader(ctx context.Context, fn func(context.Context)) error {
	for {
		if err := s.tryLead(ctx, fn); err != nil && ctx.Err() == nil {
			return err
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(3 * time.Second):
		}
	}
}

func (s *Store) tryLead(ctx context.Context, fn func(context.Context)) error {
	pooled, err := s.pool.Acquire(ctx)
	if err != nil {
		return nil // database is unavailable, try again later
	}
	conn := pooled.Hijack() // closing the connection always frees the lock
	defer conn.Close(context.WithoutCancel(ctx))

	var leader bool
	if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, leaderLock).Scan(&leader); err != nil || !leader {
		return nil
	}
	leadCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		defer cancel()
		for {
			select {
			case <-leadCtx.Done():
				return
			case <-time.After(2 * time.Second):
				pingCtx, stop := context.WithTimeout(leadCtx, 5*time.Second)
				err := conn.Ping(pingCtx)
				stop()
				if err != nil {
					return
				}
			}
		}
	}()
	fn(leadCtx)
	return nil
}

type User struct {
	ID           int64     `json:"id"`
	Email        string    `json:"email"`
	PasswordHash string    `json:"-"`
	Role         auth.Role `json:"role"`
	CreatedAt    time.Time `json:"createdAt"`
}

func (s *Store) userBy(ctx context.Context, column string, value any) (User, error) {
	rows, _ := s.pool.Query(ctx, `SELECT id, email, password_hash, role, created_at FROM users WHERE `+column+` = $1`, value)
	return one(pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[User]))
}

func (s *Store) UserByID(ctx context.Context, id int64) (User, error) { return s.userBy(ctx, "id", id) }
func (s *Store) UserByEmail(ctx context.Context, email string) (User, error) {
	return s.userBy(ctx, "email", email)
}

func (s *Store) Users(ctx context.Context) ([]User, error) {
	rows, _ := s.pool.Query(ctx, `SELECT id, email, '', role, created_at FROM users ORDER BY id`)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[User])
}

func (s *Store) CreateUser(ctx context.Context, actor, email, hash string, role auth.Role) (User, error) {
	var u User
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		rows, _ := tx.Query(ctx, `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)
			RETURNING id, email, '', role, created_at`, email, hash, role)
		var err error
		if u, err = one(pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[User])); err != nil {
			return err
		}
		return audit(ctx, tx, actor, "create", "user", u.ID, map[string]any{"email": email, "role": role})
	})
	return u, err
}

func (s *Store) SetUserRole(ctx context.Context, actor string, id int64, role auth.Role) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE users SET role = $2 WHERE id = $1`, id, role)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return audit(ctx, tx, actor, "set_role", "user", id, map[string]any{"role": role})
	})
}

type AuditEntry struct {
	ID       int64          `json:"id"`
	At       time.Time      `json:"at"`
	Actor    string         `json:"actor"`
	Action   string         `json:"action"`
	Entity   string         `json:"entity"`
	EntityID int64          `json:"entityId"`
	Details  map[string]any `json:"details"`
}

// Audit returns entries older than the cursor (0 means newest).
func (s *Store) Audit(ctx context.Context, before int64, limit int) ([]AuditEntry, error) {
	rows, _ := s.pool.Query(ctx, `SELECT id, at, actor, action, entity, entity_id, details FROM audit_log
		WHERE $1 = 0 OR id < $1 ORDER BY id DESC LIMIT $2`, before, limit)
	return pgx.CollectRows(rows, pgx.RowToStructByPos[AuditEntry])
}

// audit is always written in the transaction of the change it describes.
func audit(ctx context.Context, tx pgx.Tx, actor, action, entity string, id int64, details map[string]any) error {
	_, err := tx.Exec(ctx, `INSERT INTO audit_log (actor, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5)`,
		actor, action, entity, id, details)
	return err
}

// one translates driver errors into the package's own.
func one[T any](v T, err error) (T, error) {
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return v, ErrNotFound
	case errors.As(err, &pgErr) && pgErr.Code == "23505":
		return v, ErrConflict
	}
	return v, err
}
