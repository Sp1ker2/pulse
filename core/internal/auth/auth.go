// Package auth handles passwords, sessions and roles.
package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const SessionTTL = 8 * time.Hour

type Role string

const (
	Viewer Role = "viewer"
	Editor Role = "editor"
	Admin  Role = "admin"
)

var rank = map[Role]int{Viewer: 1, Editor: 2, Admin: 3}

func (r Role) Valid() bool           { return rank[r] > 0 }
func (r Role) AtLeast(min Role) bool { return r.Valid() && rank[r] >= rank[min] }
func HashPassword(p string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(p), bcrypt.DefaultCost)
	return string(b), err
}

// dummyHash keeps the response time equal for unknown emails.
var dummyHash, _ = bcrypt.GenerateFromPassword([]byte("pulse-dummy"), bcrypt.DefaultCost)

// CheckPassword accepts an empty hash (user not found) and always spends the
// same time, so the login endpoint does not reveal which emails exist.
func CheckPassword(hash, password string) bool {
	if hash == "" {
		_ = bcrypt.CompareHashAndPassword(dummyHash, []byte(password))
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

// NewToken makes the secret of a session. The browser gets the token, the
// database only its hash. It has 130 random bits, so a fast hash is enough.
func NewToken() (token string, hash []byte) {
	token = rand.Text()
	return token, HashToken(token)
}

func HashToken(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}
