package store

import (
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"pulse/core/internal/auth"
)

func TestAKeyIsWeakerThanItsOwner(t *testing.T) {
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
	email, _ := auth.NewToken()
	u := User{Email: email + "@example.com"}
	if err := db.pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', 'admin') RETURNING id`, u.Email).Scan(&u.ID); err != nil {
		t.Fatal(err)
	}
	for readOnly, want := range map[bool]auth.Role{false: auth.Editor, true: auth.Viewer} {
		_, hash := auth.NewToken()
		k, err := db.CreateKey(ctx, u, "a", readOnly, hash, time.Hour, 10)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := db.UserByKey(ctx, hash); err != nil || got.ID != u.ID || got.Role != want {
			t.Errorf("readOnly %v: %v, %v", readOnly, got, err)
		}
		if err := db.DeleteKey(ctx, User{ID: u.ID + 1}, k.ID); !errors.Is(err, ErrNotFound) {
			t.Error("somebody else deleted the key", err)
		}
		if err := db.DeleteKey(ctx, u, k.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := db.UserByKey(ctx, hash); !errors.Is(err, ErrNotFound) {
			t.Error("a deleted key works", err)
		}
	}
	_, old := auth.NewToken()
	if _, err := db.CreateKey(ctx, u, "old", false, old, -time.Minute, 10); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UserByKey(ctx, old); !errors.Is(err, ErrNotFound) {
		t.Error("an expired key works", err)
	}

	// Ten programs ask at once, there is place for three.
	var all sync.WaitGroup
	for range 10 {
		all.Go(func() {
			_, hash := auth.NewToken()
			_, _ = db.CreateKey(ctx, u, "many", false, hash, time.Hour, 3)
		})
	}
	all.Wait()
	if got, err := db.Keys(ctx, u.ID); err != nil || len(got) != 3 {
		t.Errorf("%d keys, %v", len(got), err)
	}
}
