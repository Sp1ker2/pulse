package httpapi

import (
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"pulse/core/internal/auth"
	"pulse/core/internal/store"
)

const (
	keyPrefix = "pulse_" // so that scanners of leaked secrets recognize it
	maxKeys   = 10
	perMinute = 120 // requests with one key
)

// byKey finds who the program works for. ok is false if the request brings no key.
func (a *API) byKey(r *http.Request) (u store.User, ok bool, err error) {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return u, false, nil
	}
	hash := auth.HashToken(token)
	if u, err = a.DB.UserByKey(r.Context(), hash); errors.Is(err, store.ErrNotFound) {
		// Guessing is hopeless with 130 random bits, but it should not cost anything either.
		if err := a.limit(r, "badkey", 30, time.Minute); err != nil {
			return u, true, err
		}
		return u, true, fail(401, "bad_key", "Ключ невідомий або його термін минув")
	}
	if err == nil && !a.Redis.Allow(r.Context(), "key:"+hex.EncodeToString(hash[:8]), perMinute, time.Minute) {
		err = fail(429, "rate_limited", "Забагато запитів із цим ключем, зачекайте хвилину")
	}
	return u, true, err
}

// person lets in only those who have logged in themselves: a key must not make more keys.
func (a *API) person(h handler) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		if r.Header.Get("Authorization") != "" {
			return fail(403, "forbidden", "Ключами керують лише після входу, а не ключем")
		}
		return a.require(auth.Viewer, h)(w, r)
	}
}

func (a *API) listKeys(w http.ResponseWriter, r *http.Request) error {
	list, err := a.DB.Keys(r.Context(), currentUser(r).ID)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, list)
}

func (a *API) createKey(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Name     string `json:"name"`
		Days     int    `json:"days"`
		ReadOnly bool   `json:"readOnly"`
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	in.Name = strings.TrimSpace(in.Name)
	if n := utf8.RuneCountInString(in.Name); n < 1 || n > 60 {
		return fail(422, "validation", "Назва: від 1 до 60 символів")
	}
	if in.Days < 1 || in.Days > 365 {
		return fail(422, "validation", "Термін: від 1 до 365 днів")
	}
	u, ttl, most := currentUser(r), time.Duration(in.Days)*24*time.Hour, maxKeys
	if u.Email == DemoEmail { // everybody shares this account
		ttl, most = time.Hour, 50
	}
	token, _ := auth.NewToken()
	token = keyPrefix + token
	k, err := a.DB.CreateKey(r.Context(), u, in.Name, in.ReadOnly, auth.HashToken(token), ttl, most)
	if errors.Is(err, store.ErrNotFound) {
		return fail(409, "limit", fmt.Sprintf("Максимум ключів: %d. Видаліть зайвий", most))
	}
	if err != nil {
		return err
	}
	// The only time the key leaves the server.
	return writeJSON(w, 201, struct {
		store.Key
		Token string `json:"key"`
	}{k, token})
}

func (a *API) deleteKey(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	if err := a.DB.DeleteKey(r.Context(), currentUser(r), id); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}
