// Package ratelimit is a fixed window limiter and a small cache on Redis, so
// that limits are shared by all replicas.
package ratelimit

import (
	"context"
	"log/slog"
	"time"

	"github.com/redis/go-redis/v9"
)

type Redis struct{ client *redis.Client }

func New(addr string) *Redis {
	return &Redis{redis.NewClient(&redis.Options{Addr: addr, ReadTimeout: time.Second, DialTimeout: time.Second})}
}

func (r *Redis) Close() error { return r.client.Close() }

var script = redis.NewScript(`
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n`)

// Allow fails open: without Redis the site keeps working, just without limits.
func (r *Redis) Allow(ctx context.Context, key string, limit int, window time.Duration) bool {
	n, err := script.Run(ctx, r.client, []string{"rl:" + key}, window.Milliseconds()).Int()
	if err != nil {
		slog.Warn("rate limiter unavailable", "err", err)
		return true
	}
	return n <= limit
}

// Cached returns the stored value or builds and stores it. Redis errors only
// cost a rebuild.
func (r *Redis) Cached(ctx context.Context, key string, ttl time.Duration, build func() ([]byte, error)) ([]byte, error) {
	if b, err := r.client.Get(ctx, "cache:"+key).Bytes(); err == nil {
		return b, nil
	}
	b, err := build()
	if err == nil {
		_ = r.client.Set(ctx, "cache:"+key, b, ttl).Err()
	}
	return b, err
}
