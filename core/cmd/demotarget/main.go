// demotarget imitates the monitored services and can be broken on request.
// It must stay inside the internal network: /chaos has no authentication.
package main

import (
	"log"
	"net/http"
	"sync"
	"time"

	"pulse/core/internal/demo"
)

const maxTTL = 2 * time.Minute

type fault struct {
	mode  string
	until time.Time
}

func newHandler() http.Handler {
	services := map[string]demo.Service{}
	for _, s := range demo.Services {
		services[s.Key] = s
	}
	var mu sync.Mutex
	faults := map[string]fault{}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /svc/{key}", func(w http.ResponseWriter, r *http.Request) {
		s, ok := services[r.PathValue("key")]
		if !ok {
			http.NotFound(w, r)
			return
		}
		mu.Lock()
		f := faults[s.Key]
		mu.Unlock()
		ms := s.Latency(r.Header.Get("X-Pulse-Region"))
		active := time.Now().Before(f.until)
		if active && f.mode == "latency" {
			ms = ms*4 + 600
		}
		time.Sleep(time.Duration(ms * float64(time.Millisecond)))
		if active && f.mode == "errors" {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("POST /chaos", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		ttl, err := time.ParseDuration(q.Get("ttl"))
		_, known := services[q.Get("service")]
		mode := q.Get("mode")
		if err != nil || ttl <= 0 || ttl > maxTTL || !known || (mode != "latency" && mode != "errors") {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		faults[q.Get("service")] = fault{mode, time.Now().Add(ttl)}
		mu.Unlock()
	})
	// Accepts webhooks, to see them work without a server of one's own.
	mux.HandleFunc("POST /hook", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	return mux
}

func main() {
	srv := &http.Server{Addr: ":8081", Handler: newHandler(), ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(srv.ListenAndServe())
}
