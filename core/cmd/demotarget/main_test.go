package main

import (
	"net/http/httptest"
	"testing"
)

func TestChaos(t *testing.T) {
	h := newHandler()
	do := func(method, url string) int {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(method, url, nil))
		return w.Code
	}
	if c := do("GET", "/svc/media"); c != 200 {
		t.Fatalf("healthy service: %d", c)
	}
	if c := do("POST", "/chaos?service=media&mode=errors&ttl=1m"); c != 200 {
		t.Fatalf("chaos: %d", c)
	}
	if c := do("GET", "/svc/media"); c != 503 {
		t.Fatalf("broken service: %d", c)
	}
	if c := do("GET", "/svc/auth"); c != 200 {
		t.Fatalf("neighbour is affected: %d", c)
	}
	if c := do("POST", "/chaos?service=media&mode=errors&ttl=10h"); c != 400 {
		t.Fatalf("endless chaos accepted: %d", c)
	}
}
