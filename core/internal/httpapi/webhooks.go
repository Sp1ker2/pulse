package httpapi

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"pulse/core/internal/netguard"
	"pulse/core/internal/store"
	"pulse/core/internal/webhook"
)

func (a *API) listWebhooks(w http.ResponseWriter, r *http.Request) error {
	list, err := a.DB.Webhooks(r.Context())
	if err != nil {
		return err
	}
	return writeJSON(w, 200, list)
}

func (a *API) createWebhook(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		URL string `json:"url"`
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	in.URL = strings.TrimSpace(in.URL)
	if netguard.ValidateURL(in.URL) != nil {
		return fail(422, "validation", "Потрібна адреса http(s) без логіна й пароля")
	}
	existing, err := a.DB.Webhooks(r.Context())
	if err != nil {
		return err
	}
	if len(existing) >= maxWebhooks {
		return fail(409, "limit", fmt.Sprintf("Максимум адрес: %d", maxWebhooks))
	}
	secret := webhook.NewSecret()
	hook, err := a.DB.CreateWebhook(r.Context(), currentUser(r).Email, in.URL, secret)
	if err != nil {
		return err
	}
	// The only time the secret leaves the server.
	return writeJSON(w, 201, struct {
		store.Webhook
		Secret string `json:"secret"`
	}{hook, secret})
}

func (a *API) enableWebhook(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var in struct {
		Enabled bool `json:"enabled"`
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	hook, err := a.DB.EnableWebhook(r.Context(), currentUser(r).Email, id, in.Enabled)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, hook)
}

func (a *API) deleteWebhook(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	if err := a.DB.DeleteWebhook(r.Context(), currentUser(r).Email, id); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

func (a *API) testWebhook(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	if err := a.limit(r, "webhook", 10, time.Minute); err != nil {
		return err
	}
	if err := a.DB.TestWebhook(r.Context(), id); err != nil {
		return err
	}
	w.WriteHeader(202)
	return nil
}

func (a *API) listDeliveries(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	list, err := a.DB.Deliveries(r.Context(), id, 20)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, list)
}

func (a *API) retryDelivery(w http.ResponseWriter, r *http.Request) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	if err := a.DB.RetryDelivery(r.Context(), id); err != nil {
		return err
	}
	w.WriteHeader(202)
	return nil
}
