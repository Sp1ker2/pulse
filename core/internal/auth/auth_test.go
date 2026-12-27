package auth

import (
	"testing"
	"time"
)

func TestTokens(t *testing.T) {
	tokens := NewTokens([]byte("0123456789abcdef0123456789abcdef"))
	raw, err := tokens.Issue(42, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if id, err := tokens.Parse(raw); err != nil || id != 42 {
		t.Fatalf("Parse = %d, %v", id, err)
	}
	if _, err := NewTokens([]byte("another-secret-another-secret-00")).Parse(raw); err == nil {
		t.Error("token signed with another secret was accepted")
	}
	expired, _ := tokens.Issue(42, time.Now().Add(-TokenTTL-time.Minute))
	if _, err := tokens.Parse(expired); err == nil {
		t.Error("expired token was accepted")
	}
}

func TestRoles(t *testing.T) {
	if !Admin.AtLeast(Editor) || Viewer.AtLeast(Editor) || Role("root").AtLeast(Viewer) {
		t.Error("role order is broken")
	}
}

func TestCheckPassword(t *testing.T) {
	hash, _ := HashPassword("correct horse")
	if !CheckPassword(hash, "correct horse") || CheckPassword(hash, "wrong") || CheckPassword("", "pulse-dummy") {
		t.Error("password check is broken")
	}
}
