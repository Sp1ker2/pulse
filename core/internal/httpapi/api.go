// Package httpapi is the public HTTP interface of the core.
package httpapi

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"

	"pulse/core/internal/auth"
	"pulse/core/internal/hub"
	"pulse/core/internal/ratelimit"
	"pulse/core/internal/store"
)

type API struct {
	DB           *store.Store
	Redis        *ratelimit.Redis
	Hub          *hub.Hub
	Notify       func(store.Incident) // pushes an incident change to browsers
	LoggedOut    func(session string) // closes the live streams of a session
	Reload       func()               // tells the scheduler that monitors changed
	Ready        func() bool
	AnalyticsURL string
	DemoURL      string
	CookieSecure bool
	Internal     *http.Client // for our own services, not for user URLs
}

type apiError struct {
	status  int
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *apiError) Error() string { return e.Message }

func fail(status int, code, message string) error { return &apiError{status, code, message} }

type handler func(w http.ResponseWriter, r *http.Request) error

func (h handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	err := h(w, r)
	if err == nil {
		return
	}
	var ae *apiError
	switch {
	case errors.As(err, &ae):
	case errors.Is(err, store.ErrNotFound):
		ae = &apiError{404, "not_found", "Об’єкт не знайдено"}
	case errors.Is(err, store.ErrConflict):
		ae = &apiError{409, "conflict", "Об’єкт уже змінено або він існує"}
	case errors.Is(r.Context().Err(), context.Canceled):
		return // the browser is gone
	default:
		slog.Error("request failed", "method", r.Method, "route", r.Pattern, "err", err)
		ae = &apiError{500, "internal", "Внутрішня помилка"}
	}
	writeJSON(w, ae.status, map[string]any{"error": ae})
}

func writeJSON(w http.ResponseWriter, status int, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	writeRaw(w, status, b)
	return nil
}

func writeRaw(w http.ResponseWriter, status int, b []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(b)
}

func readJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return fail(400, "bad_json", "Некоректний JSON")
	}
	return nil
}

func pathID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		return 0, store.ErrNotFound
	}
	return id, nil
}

func queryInt(r *http.Request, key string) int64 {
	n, _ := strconv.ParseInt(r.URL.Query().Get(key), 10, 64)
	return max(n, 0)
}

func clientIP(r *http.Request) string { return r.Header.Get("X-Real-IP") } // set by nginx

func (a *API) limit(r *http.Request, name string, n int, window time.Duration) error {
	if a.Redis.Allow(r.Context(), name+":"+clientIP(r), n, window) {
		return nil
	}
	return fail(429, "rate_limited", "Забагато запитів, спробуйте трохи пізніше")
}

type userKey struct{}

func currentUser(r *http.Request) store.User { return r.Context().Value(userKey{}).(store.User) }

const cookieName = "pulse_session"

func (a *API) session(r *http.Request) (store.User, error) {
	unauthorized := fail(401, "unauthorized", "Потрібно увійти")
	cookie, err := r.Cookie(cookieName)
	if err != nil {
		return store.User{}, unauthorized
	}
	u, err := a.DB.UserBySession(r.Context(), auth.HashToken(cookie.Value))
	if errors.Is(err, store.ErrNotFound) {
		return u, unauthorized
	}
	return u, err
}

func (a *API) require(role auth.Role, h handler) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		u, program, err := a.byKey(r)
		if !program {
			u, err = a.session(r)
		}
		if err != nil {
			return err
		}
		if !u.Role.AtLeast(role) {
			return fail(403, "forbidden", "Недостатньо прав")
		}
		return h(w, r.WithContext(context.WithValue(r.Context(), userKey{}, u)))
	}
}

func (a *API) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) })
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if !a.Ready() || a.DB.Ping(r.Context()) != nil {
			w.WriteHeader(503)
		}
	})

	mux.Handle("POST /api/auth/login", handler(a.login))
	mux.Handle("POST /api/auth/demo", handler(a.demoLogin))
	mux.Handle("POST /api/auth/logout", handler(a.logout))
	mux.Handle("GET /api/auth/me", a.require(auth.Viewer, a.me))

	mux.Handle("GET /api/public/overview", handler(a.publicOverview))
	mux.Handle("GET /api/public/monitors/{id}/series", handler(a.publicSeries))
	mux.Handle("GET /api/public/incidents", handler(a.publicIncidents))
	mux.Handle("POST /api/public/chaos", handler(a.chaos))

	mux.Handle("GET /api/monitors", a.require(auth.Viewer, a.listMonitors))
	mux.Handle("POST /api/monitors", a.require(auth.Editor, a.createMonitor))
	mux.Handle("PUT /api/monitors/{id}", a.require(auth.Editor, a.updateMonitor))
	mux.Handle("DELETE /api/monitors/{id}", a.require(auth.Editor, a.deleteMonitor))
	mux.Handle("GET /api/monitors/{id}/series", a.require(auth.Viewer, a.series))
	mux.Handle("GET /api/monitors/{id}/report", a.require(auth.Viewer, a.analytics("report")))
	mux.Handle("GET /api/monitors/{id}/forecast", a.require(auth.Viewer, a.analytics("forecast")))

	mux.Handle("GET /api/incidents", a.require(auth.Viewer, a.listIncidents))
	mux.Handle("GET /api/incidents/{id}/events", a.require(auth.Viewer, a.incidentEvents))
	mux.Handle("POST /api/incidents/{id}/ack", a.require(auth.Editor, a.setIncident("acknowledged")))
	mux.Handle("POST /api/incidents/{id}/resolve", a.require(auth.Editor, a.setIncident("resolved")))

	// Only for administrators: an address of a webhook is often a secret itself.
	mux.Handle("GET /api/webhooks", a.require(auth.Admin, a.listWebhooks))
	mux.Handle("POST /api/webhooks", a.require(auth.Admin, a.createWebhook))
	mux.Handle("PUT /api/webhooks/{id}", a.require(auth.Admin, a.enableWebhook))
	mux.Handle("DELETE /api/webhooks/{id}", a.require(auth.Admin, a.deleteWebhook))
	mux.Handle("POST /api/webhooks/{id}/test", a.require(auth.Admin, a.testWebhook))
	mux.Handle("GET /api/webhooks/{id}/deliveries", a.require(auth.Admin, a.listDeliveries))
	mux.Handle("POST /api/deliveries/{id}/retry", a.require(auth.Admin, a.retryDelivery))

	mux.Handle("GET /api/keys", a.person(a.listKeys))
	mux.Handle("POST /api/keys", a.person(a.createKey))
	mux.Handle("DELETE /api/keys/{id}", a.person(a.deleteKey))

	mux.Handle("GET /api/audit", a.require(auth.Admin, a.listAudit))
	mux.Handle("GET /api/users", a.require(auth.Admin, a.listUsers))
	mux.Handle("POST /api/users", a.require(auth.Admin, a.createUser))
	mux.Handle("PUT /api/users/{id}/role", a.require(auth.Admin, a.setRole))

	// The socket is outside otelhttp: a span for a day-long connection is useless.
	root := http.NewServeMux()
	root.HandleFunc("GET /api/ws", func(w http.ResponseWriter, r *http.Request) {
		var s hub.Session
		if _, err := a.session(r); err == nil {
			cookie, _ := r.Cookie(cookieName)
			hash := auth.HashToken(cookie.Value)
			s = hub.Session{ID: hex.EncodeToString(hash), Alive: func(ctx context.Context) bool {
				ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
				defer cancel()
				_, err := a.DB.UserBySession(ctx, hash)
				return !errors.Is(err, store.ErrNotFound) // a busy database does not log anybody out
			}}
		}
		a.Hub.Serve(w, r, s)
	})
	root.Handle("/", otelhttp.NewHandler(mux, "http", otelhttp.WithSpanNameFormatter(
		func(_ string, r *http.Request) string { return r.Method + " " + r.URL.Path })))

	return http.NewCrossOriginProtection().Handler(root) // CSRF
}
