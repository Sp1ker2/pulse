package httpapi

import (
	"testing"

	"pulse/core/internal/store"
)

func TestValidateMonitor(t *testing.T) {
	valid := func() store.MonitorInput {
		return store.MonitorInput{Name: " Сайт ", URL: "https://example.com", Method: "GET", IntervalS: 30,
			TimeoutMs: 5000, ExpectedStatus: 200, Regions: []string{"nyc", "fra", "nyc"}}
	}
	in := valid()
	if err := validateMonitor(&in); err != nil {
		t.Fatal(err)
	}
	if in.Name != "Сайт" || len(in.Regions) != 2 {
		t.Errorf("input is not normalized: %+v", in)
	}
	for name, breakIt := range map[string]func(*store.MonitorInput){
		"empty name":     func(m *store.MonitorInput) { m.Name = "  " },
		"file url":       func(m *store.MonitorInput) { m.URL = "file:///etc/passwd" },
		"post":           func(m *store.MonitorInput) { m.Method = "POST" },
		"interval":       func(m *store.MonitorInput) { m.IntervalS = 1 },
		"timeout":        func(m *store.MonitorInput) { m.TimeoutMs = 60000 },
		"status":         func(m *store.MonitorInput) { m.ExpectedStatus = 42 },
		"no regions":     func(m *store.MonitorInput) { m.Regions = nil },
		"unknown region": func(m *store.MonitorInput) { m.Regions = []string{"mars"} },
	} {
		in := valid()
		breakIt(&in)
		if validateMonitor(&in) == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
