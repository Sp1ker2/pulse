package auth

import (
	"bytes"
	"testing"
)

func TestTokensAreDifferent(t *testing.T) {
	a, hash := NewToken()
	b, _ := NewToken()
	if a == b || len(a) < 26 || !bytes.Equal(hash, HashToken(a)) || bytes.Contains(hash, []byte(a)) {
		t.Error("session tokens are broken")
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
