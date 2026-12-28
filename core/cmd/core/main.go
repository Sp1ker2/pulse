package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"

	"pulse/core/internal/checker"
	"pulse/core/internal/config"
	"pulse/core/internal/events"
	"pulse/core/internal/httpapi"
	"pulse/core/internal/hub"
	"pulse/core/internal/netguard"
	"pulse/core/internal/ratelimit"
	"pulse/core/internal/store"
	"pulse/core/internal/telemetry"
	"pulse/core/internal/webhook"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil && !errors.Is(err, context.Canceled) {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run(ctx context.Context) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	flushTraces, err := telemetry.Setup(ctx)
	if err != nil {
		return err
	}
	defer func() {
		c, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = flushTraces(c)
	}()

	db, err := store.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := db.Migrate(ctx); err != nil {
		return err
	}
	if err := seed(ctx, db, cfg); err != nil {
		return err
	}
	redis := ratelimit.New(cfg.RedisAddr)
	defer redis.Close()
	bus, err := events.Connect(ctx, cfg.NATSURL)
	if err != nil {
		return err
	}
	defer bus.Close()

	live := hub.New()
	if err := bus.Live(events.SubjectCheck, func(b []byte) { live.Broadcast("check", b) }); err != nil {
		return err
	}
	if err := bus.Live(events.SubjectIncident, func(b []byte) { live.Broadcast("incident", b) }); err != nil {
		return err
	}
	if err := bus.Live(events.SubjectLogout, func(b []byte) { live.End(string(b)) }); err != nil {
		return err
	}
	stopAnomalies, err := bus.ConsumeAnomalies(ctx, db)
	if err != nil {
		return err
	}
	defer stopAnomalies()

	checks := checker.New(db, bus, netguard.NewClient(cfg.AllowedHosts), cfg.Workers)
	var background sync.WaitGroup
	background.Go(func() { _ = db.AsLeader(ctx, checks.Run) })
	background.Go(func() { webhook.New(db, netguard.NewClient(cfg.AllowedHosts)).Run(ctx) })

	api := &httpapi.API{
		DB: db, Redis: redis, Hub: live,
		Notify: bus.PublishIncident, LoggedOut: bus.PublishLogout, Reload: checks.Reload, Ready: bus.Connected,
		AnalyticsURL: cfg.AnalyticsURL, DemoURL: cfg.DemoTargetURL, CookieSecure: cfg.CookieSecure,
		Internal: &http.Client{Timeout: 10 * time.Second, Transport: otelhttp.NewTransport(http.DefaultTransport)},
	}
	srv := &http.Server{Addr: cfg.Addr, Handler: api.Handler(), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 2 * time.Minute}
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	slog.Info("core started", "addr", cfg.Addr)

	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	slog.Info("shutting down")
	live.Shutdown()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err = srv.Shutdown(shutdownCtx)
	background.Wait() // running checks are finished and saved
	return err
}
