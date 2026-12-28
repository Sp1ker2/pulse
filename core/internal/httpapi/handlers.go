package httpapi

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"pulse/core/internal/auth"
	"pulse/core/internal/netguard"
	"pulse/core/internal/store"
)

const (
	DemoEmail   = "demo@pulse.local"
	maxMonitors = 30
	maxWebhooks = 10
	chaosTTL    = 40 * time.Second
)

var Regions = []string{"fra", "nyc", "sfo", "gru", "sgp", "syd"}

// ---- auth

func (a *API) setSession(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: value, Path: "/", MaxAge: maxAge,
		HttpOnly: true, Secure: a.CookieSecure, SameSite: http.SameSiteStrictMode})
}

func (a *API) startSession(w http.ResponseWriter, r *http.Request, u store.User) error {
	token, hash := auth.NewToken()
	if err := a.DB.CreateSession(r.Context(), u.ID, hash, auth.SessionTTL); err != nil {
		return err
	}
	a.setSession(w, token, int(auth.SessionTTL.Seconds()))
	return writeJSON(w, 200, u)
}

func (a *API) login(w http.ResponseWriter, r *http.Request) error {
	if err := a.limit(r, "login", 10, time.Minute); err != nil {
		return err
	}
	var in struct{ Email, Password string }
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	email := strings.ToLower(strings.TrimSpace(in.Email))
	u, err := a.DB.UserByEmail(r.Context(), email)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return err
	}
	if !auth.CheckPassword(u.PasswordHash, in.Password) {
		return fail(401, "bad_credentials", "Неверная почта или пароль")
	}
	return a.startSession(w, r, u)
}

func (a *API) demoLogin(w http.ResponseWriter, r *http.Request) error {
	if err := a.limit(r, "demo", 20, time.Minute); err != nil {
		return err
	}
	u, err := a.DB.UserByEmail(r.Context(), DemoEmail)
	if err != nil {
		return err
	}
	return a.startSession(w, r, u)
}

func (a *API) logout(w http.ResponseWriter, r *http.Request) error {
	if cookie, err := r.Cookie(cookieName); err == nil {
		hash := auth.HashToken(cookie.Value)
		if err := a.DB.DeleteSession(r.Context(), hash); err != nil {
			return err
		}
		a.LoggedOut(hex.EncodeToString(hash))
	}
	a.setSession(w, "", -1)
	w.WriteHeader(204)
	return nil
}

func (a *API) me(w http.ResponseWriter, r *http.Request) error {
	return writeJSON(w, 200, currentUser(r))
}

// ---- public pages

func (a *API) publicOverview(w http.ResponseWriter, r *http.Request) error {
	b, err := a.Redis.Cached(r.Context(), "overview", 2*time.Second, func() ([]byte, error) {
		all, err := a.DB.Summaries(r.Context())
		if err != nil {
			return nil, err
		}
		public := slices.DeleteFunc(all, func(s store.Summary) bool { return !s.IsPublic || !s.Enabled })
		for i := range public {
			public[i].URL = "" // where the service lives is nobody's business
		}
		return json.Marshal(public)
	})
	if err != nil {
		return err
	}
	writeRaw(w, 200, b)
	return nil
}

var ranges = map[string]struct{ span, step, cache time.Duration }{
	"15m": {15 * time.Minute, 10 * time.Second, 2 * time.Second},
	"1h":  {time.Hour, 30 * time.Second, 5 * time.Second},
	"24h": {24 * time.Hour, 10 * time.Minute, time.Minute},
}

func (a *API) writeSeries(w http.ResponseWriter, r *http.Request, id int64) error {
	name := r.URL.Query().Get("range")
	rng, ok := ranges[name]
	if !ok {
		return fail(400, "bad_range", "range: 15m, 1h или 24h")
	}
	b, err := a.Redis.Cached(r.Context(), fmt.Sprintf("series:%d:%s", id, name), rng.cache, func() ([]byte, error) {
		points, err := a.DB.Series(r.Context(), id, rng.span, rng.step)
		if err != nil {
			return nil, err
		}
		return json.Marshal(points)
	})
	if err != nil {
		return err
	}
	writeRaw(w, 200, b)
	return nil
}

func (a *API) publicSeries(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	m, err := a.DB.Monitor(r.Context(), id)
	if err != nil {
		return err
	}
	if !m.IsPublic {
		return store.ErrNotFound
	}
	return a.writeSeries(w, r, id)
}

func (a *API) publicIncidents(w http.ResponseWriter, r *http.Request) error {
	list, err := a.DB.Incidents(r.Context(), store.IncidentFilter{PublicOnly: true, Limit: 20})
	if err != nil {
		return err
	}
	return writeJSON(w, 200, list)
}

// chaos breaks one of the bundled demo services for a short time.
func (a *API) chaos(w http.ResponseWriter, r *http.Request) error {
	if err := a.limit(r, "chaos", 6, time.Minute); err != nil {
		return err
	}
	var in struct {
		MonitorID int64  `json:"monitorId"`
		Mode      string `json:"mode"`
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if in.Mode != "latency" && in.Mode != "errors" {
		return fail(400, "bad_mode", "mode: latency или errors")
	}
	m, err := a.DB.Monitor(r.Context(), in.MonitorID)
	if err != nil {
		return err
	}
	if m.DemoService == nil {
		return fail(403, "not_demo", "Ломать можно только демо-сервисы")
	}
	q := url.Values{"service": {*m.DemoService}, "mode": {in.Mode}, "ttl": {chaosTTL.String()}}
	req, err := http.NewRequestWithContext(r.Context(), "POST", a.DemoURL+"/chaos?"+q.Encode(), nil)
	if err != nil {
		return err
	}
	resp, err := a.Internal.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("demo target returned %d", resp.StatusCode)
	}
	now := time.Now().UTC()
	return writeJSON(w, 202, map[string]any{"startedAt": now, "endsAt": now.Add(chaosTTL)})
}

// ---- monitors

func validateMonitor(in *store.MonitorInput) error {
	in.Name, in.URL = strings.TrimSpace(in.Name), strings.TrimSpace(in.URL)
	bad := func(msg string) error { return fail(422, "validation", msg) }
	if n := utf8.RuneCountInString(in.Name); n < 1 || n > 80 {
		return bad("Название: от 1 до 80 символов")
	}
	if netguard.ValidateURL(in.URL) != nil {
		return bad("Нужен адрес http(s) без логина и пароля")
	}
	if in.Method != "GET" && in.Method != "HEAD" {
		return bad("Метод: GET или HEAD")
	}
	if in.IntervalS < 3 || in.IntervalS > 3600 {
		return bad("Интервал: от 3 до 3600 секунд")
	}
	if in.TimeoutMs < 100 || in.TimeoutMs > 30000 {
		return bad("Таймаут: от 100 до 30000 мс")
	}
	if in.ExpectedStatus < 100 || in.ExpectedStatus > 599 {
		return bad("Ожидаемый статус: от 100 до 599")
	}
	slices.Sort(in.Regions)
	in.Regions = slices.Compact(in.Regions)
	if len(in.Regions) == 0 || slices.ContainsFunc(in.Regions, func(s string) bool { return !slices.Contains(Regions, s) }) {
		return bad("Выберите хотя бы один регион")
	}
	return nil
}

func (a *API) listMonitors(w http.ResponseWriter, r *http.Request) error {
	list, err := a.DB.Summaries(r.Context())
	if err != nil {
		return err
	}
	return writeJSON(w, 200, list)
}

func (a *API) createMonitor(w http.ResponseWriter, r *http.Request) error {
	var in store.MonitorInput
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if err := validateMonitor(&in); err != nil {
		return err
	}
	existing, err := a.DB.Monitors(r.Context())
	if err != nil {
		return err
	}
	if len(existing) >= maxMonitors {
		return fail(409, "limit", fmt.Sprintf("Не больше %d мониторов", maxMonitors))
	}
	// The shared demo account must not be able to write on the public page.
	in.IsPublic = in.IsPublic && currentUser(r).Role == auth.Admin
	m, err := a.DB.CreateMonitor(r.Context(), currentUser(r).Email, in, nil)
	if err != nil {
		return err
	}
	a.Reload()
	return writeJSON(w, 201, m)
}

func (a *API) updateMonitor(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var in store.MonitorInput
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if err := validateMonitor(&in); err != nil {
		return err
	}
	old, err := a.DB.Monitor(r.Context(), id)
	if err != nil {
		return err
	}
	if currentUser(r).Role != auth.Admin && (old.IsPublic || in.IsPublic) {
		return fail(403, "public_monitor", "Публичные мониторы меняет только администратор")
	}
	m, err := a.DB.UpdateMonitor(r.Context(), currentUser(r).Email, id, in)
	if err != nil {
		return err
	}
	if !m.Enabled {
		if err := a.closeIncidents(r, id); err != nil {
			return err
		}
	}
	a.Reload()
	return writeJSON(w, 200, m)
}

// closeIncidents is for a monitor that nobody will check any more: nothing
// else would close them, and receivers of webhooks would wait for ever.
func (a *API) closeIncidents(r *http.Request, monitor int64) error {
	for _, kind := range []string{"down", "latency"} {
		inc, err := a.DB.ResolveByDetector(r.Context(), monitor, kind)
		if err != nil {
			return err
		}
		if inc != nil {
			a.Notify(*inc)
		}
	}
	return nil
}

func (a *API) deleteMonitor(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	m, err := a.DB.Monitor(r.Context(), id)
	if err != nil {
		return err
	}
	if m.IsPublic && currentUser(r).Role != auth.Admin {
		return fail(403, "public_monitor", "Публичные мониторы удаляет только администратор")
	}
	if err := a.closeIncidents(r, id); err != nil {
		return err
	}
	if err := a.DB.DeleteMonitor(r.Context(), currentUser(r).Email, id); err != nil {
		return err
	}
	a.Reload()
	w.WriteHeader(204)
	return nil
}

func (a *API) series(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	return a.writeSeries(w, r, id)
}

// analytics proxies a report from the Python service.
func (a *API) analytics(kind string) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := pathID(r)
		if err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(r.Context(), "GET", fmt.Sprintf("%s/monitors/%d/%s", a.AnalyticsURL, id, kind), nil)
		if err != nil {
			return err
		}
		resp, err := a.Internal.Do(req)
		if err != nil {
			return fail(502, "analytics_unavailable", "Аналитика временно недоступна")
		}
		defer resp.Body.Close()
		if resp.StatusCode == 404 {
			return fail(404, "no_data", "Пока мало данных")
		}
		var buf bytes.Buffer
		if _, err := io.Copy(&buf, io.LimitReader(resp.Body, 1<<20)); err != nil || resp.StatusCode != 200 {
			return fail(502, "analytics_unavailable", "Аналитика временно недоступна")
		}
		writeRaw(w, 200, buf.Bytes())
		return nil
	}
}

// ---- incidents

func (a *API) listIncidents(w http.ResponseWriter, r *http.Request) error {
	status := r.URL.Query().Get("status")
	if !slices.Contains([]string{"", "active", "open", "acknowledged", "resolved"}, status) {
		return fail(400, "bad_status", "Неизвестный статус")
	}
	list, err := a.DB.Incidents(r.Context(), store.IncidentFilter{
		Status: status, MonitorID: queryInt(r, "monitor"), Before: queryInt(r, "before"), Limit: 50})
	if err != nil {
		return err
	}
	return writeJSON(w, 200, list)
}

func (a *API) incidentEvents(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	list, err := a.DB.IncidentEvents(r.Context(), id)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, list)
}

func (a *API) setIncident(status string) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := pathID(r)
		if err != nil {
			return err
		}
		inc, err := a.DB.SetIncidentStatus(r.Context(), currentUser(r).Email, id, status)
		if err != nil {
			return err
		}
		a.Notify(inc)
		return writeJSON(w, 200, inc)
	}
}

// ---- administration

func (a *API) listAudit(w http.ResponseWriter, r *http.Request) error {
	list, err := a.DB.Audit(r.Context(), queryInt(r, "before"), 50)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, list)
}

func (a *API) listUsers(w http.ResponseWriter, r *http.Request) error {
	list, err := a.DB.Users(r.Context())
	if err != nil {
		return err
	}
	return writeJSON(w, 200, list)
}

func (a *API) createUser(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Email    string    `json:"email"`
		Password string    `json:"password"`
		Role     auth.Role `json:"role"`
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	if at := strings.IndexByte(in.Email, '@'); at < 1 || at == len(in.Email)-1 || len(in.Email) > 254 {
		return fail(422, "validation", "Некорректная почта")
	}
	if len(in.Password) < 10 || len(in.Password) > 72 { // 72 bytes is the bcrypt limit
		return fail(422, "validation", "Пароль: от 10 до 72 символов")
	}
	if !in.Role.Valid() {
		return fail(422, "validation", "Неизвестная роль")
	}
	hash, err := auth.HashPassword(in.Password)
	if err != nil {
		return err
	}
	u, err := a.DB.CreateUser(r.Context(), currentUser(r).Email, in.Email, hash, in.Role)
	if err != nil {
		return err
	}
	return writeJSON(w, 201, u)
}

func (a *API) setRole(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var in struct {
		Role auth.Role `json:"role"`
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if !in.Role.Valid() {
		return fail(422, "validation", "Неизвестная роль")
	}
	if id == currentUser(r).ID {
		return fail(409, "own_role", "Нельзя менять собственную роль")
	}
	if err := a.DB.SetUserRole(r.Context(), currentUser(r).Email, id, in.Role); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}
