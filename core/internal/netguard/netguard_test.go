package netguard

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func TestIsPublic(t *testing.T) {
	cases := map[string]bool{
		"8.8.8.8":              true,
		"2606:4700:4700::1111": true,
		"127.0.0.1":            false,
		"10.1.2.3":             false,
		"172.16.0.1":           false,
		"192.168.1.1":          false,
		"169.254.169.254":      false, // cloud metadata
		"100.64.0.1":           false,
		"0.0.0.0":              false,
		"::1":                  false,
		"fd00::1":              false,
		"::ffff:127.0.0.1":     false, // IPv4-mapped loopback
		"64:ff9b::7f00:1":      false,
	}
	for ip, want := range cases {
		if got := IsPublic(netip.MustParseAddr(ip)); got != want {
			t.Errorf("IsPublic(%s) = %v, want %v", ip, got, want)
		}
	}
}

func TestValidateURL(t *testing.T) {
	for _, bad := range []string{"", "ftp://example.com", "file:///etc/passwd", "http://", "http://u:p@example.com"} {
		if ValidateURL(bad) == nil {
			t.Errorf("ValidateURL(%q) passed, want error", bad)
		}
	}
	if err := ValidateURL("https://example.com/health?x=1"); err != nil {
		t.Errorf("valid url rejected: %v", err)
	}
}

func TestClientBlocksLoopbackUnlessAllowed(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {}))
	defer srv.Close()

	if _, err := NewClient(nil).Get(srv.URL); !errors.Is(err, ErrBlocked) {
		t.Fatalf("loopback request: got %v, want ErrBlocked", err)
	}
	res, err := NewClient([]string{strings.TrimPrefix(srv.URL, "http://")}).Get(srv.URL)
	if err != nil {
		t.Fatalf("allowed host was blocked: %v", err)
	}
	res.Body.Close()
}
