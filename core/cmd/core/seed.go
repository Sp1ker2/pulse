package main

import (
	"context"
	"errors"
	"log/slog"
	"math/rand/v2"
	"time"

	"pulse/core/internal/auth"
	"pulse/core/internal/config"
	"pulse/core/internal/demo"
	"pulse/core/internal/httpapi"
	"pulse/core/internal/store"
)

// seed creates the accounts and, in an empty database, the demo monitors with
// a synthetic day of history, so that charts are not empty on first launch.
func seed(ctx context.Context, db *store.Store, cfg config.Config) error {
	if _, err := db.UserByEmail(ctx, cfg.AdminEmail); errors.Is(err, store.ErrNotFound) {
		hash, err := auth.HashPassword(cfg.AdminPassword)
		if err != nil {
			return err
		}
		if _, err := db.CreateUser(ctx, "system", cfg.AdminEmail, hash, auth.Admin); err != nil && !errors.Is(err, store.ErrConflict) {
			return err
		}
	}
	// "!" is not a bcrypt hash: the demo account has no password at all.
	_, err := db.CreateUser(ctx, "system", httpapi.DemoEmail, "!", auth.Editor)
	if errors.Is(err, store.ErrConflict) {
		return nil // seeded before
	}
	if err != nil {
		return err
	}

	now := time.Now().UTC()
	for _, svc := range demo.Services {
		m, err := db.CreateMonitor(ctx, "system", store.MonitorInput{
			Name: svc.Name, URL: cfg.DemoTargetURL + "/svc/" + svc.Key, Method: "GET", IntervalS: 3, TimeoutMs: 5000,
			ExpectedStatus: 200, Regions: httpapi.Regions, Enabled: true, IsPublic: true}, &svc.Key)
		if err != nil {
			return err
		}
		outage := now.Add(-time.Duration(2+rand.IntN(20)) * time.Hour)
		var history []store.Check
		for at := now.Add(-24 * time.Hour); at.Before(now); at = at.Add(time.Minute) {
			broken := svc.Flaky && at.After(outage) && at.Before(outage.Add(9*time.Minute))
			for _, region := range httpapi.Regions {
				c := store.Check{Time: at, MonitorID: m.ID, Region: region, OK: true, StatusCode: 200, LatencyMs: svc.Latency(region)}
				if broken {
					c.OK, c.StatusCode, c.Error = false, 503, "unexpected status"
				}
				history = append(history, c)
			}
		}
		if err := db.InsertChecks(ctx, history); err != nil {
			return err
		}
	}
	slog.Info("demo data created")
	return db.RefreshRollup(ctx)
}
