// Package demo describes the bundled demo services. All probes run in one
// place, so distance to a region is simulated by adding its typical latency.
package demo

import (
	"math"
	"math/rand/v2"
)

type Service struct {
	Key, Name string
	BaseMs    float64
	Flaky     bool // had an outage in the generated history
}

var Services = []Service{
	{"checkout", "Оплата", 48, false},
	{"catalog", "Каталог", 34, false},
	{"auth", "Авторизація", 26, false},
	{"search", "Пошук", 62, true},
	{"media", "Зображення", 14, false},
	{"partners", "API партнерів", 88, true},
}

var distance = map[string]float64{"fra": 8, "nyc": 82, "sfo": 146, "gru": 198, "sgp": 162, "syd": 248}

// Latency is a log-normal sample in milliseconds: real latency has a long
// right tail, not a symmetric one.
func (s Service) Latency(region string) float64 {
	ms := distance[region] + s.BaseMs*math.Exp(rand.NormFloat64()*0.22)
	return math.Round(ms*100) / 100
}
