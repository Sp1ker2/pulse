package httpapi

import (
	"encoding/json"
	"os"
	"regexp"
	"testing"
)

// Documentation that lies is worse than none: every address of the server is described, and nothing else is.
func TestEveryAddressIsDescribed(t *testing.T) {
	code, err := os.ReadFile("api.go")
	if err != nil {
		t.Fatal(err)
	}
	served := map[string]bool{}
	for _, m := range regexp.MustCompile(`"([A-Z]+) (/api/[^"]*)"`).FindAllStringSubmatch(string(code), -1) {
		served[m[1]+" "+m[2]] = true
	}
	b, err := os.ReadFile("../../../web/public/docs/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Paths map[string]map[string]any
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	verbs := map[string]string{"get": "GET", "post": "POST", "put": "PUT", "delete": "DELETE"}
	for path, all := range doc.Paths {
		for verb := range all {
			name := verbs[verb] + " " + path
			if !served[name] {
				t.Errorf("%s is described but not served", name)
			}
			delete(served, name)
		}
	}
	for name := range served {
		t.Errorf("%s is served but not described", name)
	}
}
