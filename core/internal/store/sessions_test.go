package store

import (
	"errors"
	"os"
	"testing"
	"time"

	"pulse/core/internal/auth"
)

func TestSessionEndsAtOnce(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := t.Context()
	db, err := Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	token, hash := auth.NewToken()
	var u User // not CreateUser: another test counts the lines of the journal
	if err := db.pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', $2) RETURNING id`,
		token+"@example.com", auth.Viewer).Scan(&u.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.CreateSession(ctx, u.ID, hash, time.Hour); err != nil {
		t.Fatal(err)
	}
	if got, err := db.UserBySession(ctx, auth.HashToken(token)); err != nil || got.ID != u.ID {
		t.Fatalf("UserBySession = %v, %v", got, err)
	}
	if _, err := db.UserBySession(ctx, []byte(token)); !errors.Is(err, ErrNotFound) {
		t.Error("the token itself is in the database")
	}
	if err := db.DeleteSession(ctx, hash); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UserBySession(ctx, hash); !errors.Is(err, ErrNotFound) {
		t.Error("the session works after logout")
	}

	_, old := auth.NewToken()
	if err := db.CreateSession(ctx, u.ID, old, -time.Minute); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UserBySession(ctx, old); !errors.Is(err, ErrNotFound) {
		t.Error("an expired session works")
	}
}
