// Package config reads service settings from the environment.
package config

import (
	"errors"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	Addr          string
	DatabaseURL   string
	RedisAddr     string
	NATSURL       string
	AnalyticsURL  string
	DemoTargetURL string
	JWTSecret     []byte
	AdminEmail    string
	AdminPassword string
	CookieSecure  bool
	Workers       int
	// AllowedHosts are host:port pairs exempt from the SSRF guard.
	AllowedHosts []string
}

func Load() (Config, error) {
	c := Config{
		Addr:          env("ADDR", ":8000"),
		DatabaseURL:   os.Getenv("DATABASE_URL"),
		RedisAddr:     env("REDIS_ADDR", "redis:6379"),
		NATSURL:       env("NATS_URL", "nats://nats:4222"),
		AnalyticsURL:  env("ANALYTICS_URL", "http://analytics:8001"),
		DemoTargetURL: env("DEMO_TARGET_URL", "http://demo-target:8081"),
		JWTSecret:     []byte(os.Getenv("JWT_SECRET")),
		AdminEmail:    env("ADMIN_EMAIL", "admin@pulse.local"),
		AdminPassword: os.Getenv("ADMIN_PASSWORD"),
		CookieSecure:  env("COOKIE_SECURE", "false") == "true",
	}
	for h := range strings.SplitSeq(env("ALLOWED_HOSTS", "demo-target:8081"), ",") {
		if h = strings.TrimSpace(h); h != "" {
			c.AllowedHosts = append(c.AllowedHosts, h)
		}
	}
	workers, err := strconv.Atoi(env("CHECK_WORKERS", "32"))
	if err != nil || workers < 1 {
		return c, errors.New("CHECK_WORKERS must be a positive integer")
	}
	c.Workers = workers
	if c.DatabaseURL == "" {
		return c, errors.New("DATABASE_URL is required")
	}
	if len(c.JWTSecret) < 32 {
		return c, errors.New("JWT_SECRET must be at least 32 bytes")
	}
	if len(c.AdminPassword) < 10 {
		return c, errors.New("ADMIN_PASSWORD must be at least 10 characters")
	}
	return c, nil
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
