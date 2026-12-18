package localdev

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSessionsSurviveRestartAndExpire(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	s, err := openSessions(dir, clock)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := identityByEmail("ngo2@local.test")
	tok, exp, err := s.create(id)
	if err != nil {
		t.Fatal(err)
	}
	if !exp.Equal(now.Add(sessionTTL)) || !strings.HasPrefix(tok, "local.") || len(tok) < 40 {
		t.Errorf("token %q expires %v", tok, exp)
	}
	raw, err := os.ReadFile(filepath.Clean(filepath.Join(dir, sessionFile)))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), tok) || strings.Contains(string(raw), strings.TrimPrefix(tok, "local.")) {
		t.Error("token stored in clear")
	}
	if info, _ := os.Stat(filepath.Join(dir, sessionFile)); info.Mode().Perm() != 0o600 {
		t.Errorf("mode %v", info.Mode().Perm())
	}

	// A new process (API restart) still knows the session.
	again, err := openSessions(dir, clock)
	if err != nil {
		t.Fatal(err)
	}
	got, _, ok := again.lookup(tok)
	if !ok || got.NGOID != "demo-ngo-2" {
		t.Fatalf("after restart: %+v %v", got, ok)
	}
	now = now.Add(sessionTTL)
	if _, _, ok := again.lookup(tok); ok {
		t.Error("expired session still valid")
	}
	if _, _, ok := again.lookup(""); ok {
		t.Error("empty token valid")
	}
}

func TestSessionsAreBounded(t *testing.T) {
	now := time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC)
	s, err := openSessions(t.TempDir(), func() time.Time { now = now.Add(time.Millisecond); return now })
	if err != nil {
		t.Fatal(err)
	}
	id, _ := identityByEmail("donor@local.test")
	first, _, _ := s.create(id)
	for i := 0; i < maxSessions; i++ {
		if _, _, err := s.create(id); err != nil {
			t.Fatal(err)
		}
	}
	if len(s.byID) != maxSessions {
		t.Errorf("%d sessions", len(s.byID))
	}
	if _, _, ok := s.lookup(first); ok {
		t.Error("oldest session not dropped")
	}
}

func TestCorruptSessionsFailStartup(t *testing.T) {
	for name, content := range map[string]string{
		"not json":         "{",
		"unknown version":  `{"version":2,"sessions":[]}`,
		"unknown identity": `{"version":1,"sessions":[{"hash":"` + strings.Repeat("a", 64) + `","email":"x@example.com","expiresAt":"2099-01-01T00:00:00Z"}]}`,
	} {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, sessionFile), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		_, err := openSessions(dir, time.Now)
		if !errors.Is(err, ErrCorruptState) || !strings.Contains(err.Error(), "make reset CONFIRM=wish-tree-local") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestIdentitiesAreFixed(t *testing.T) {
	want := map[string][2]string{
		"donor@local.test":  {"demo-donor-0000", ""},
		"donor2@local.test": {"demo-donor-0001", ""},
		"ngo1@local.test":   {"local-ngo-staff-1", "demo-ngo-1"},
		"ngo2@local.test":   {"local-ngo-staff-2", "demo-ngo-2"},
		"ngo3@local.test":   {"local-ngo-staff-3", "demo-ngo-3"},
	}
	if len(identities) != len(want) {
		t.Fatalf("%d identities", len(identities))
	}
	for email, w := range want {
		id, ok := identityByEmail(" " + strings.ToUpper(email) + " ")
		if !ok || id.Sub != w[0] || id.NGOID != w[1] {
			t.Errorf("%s: %+v", email, id)
		}
		c := id.claims()
		if c["sub"] != w[0] || (w[1] != "" && c["custom:ngoId"] != w[1]) {
			t.Errorf("claims %v", c)
		}
	}
	if _, ok := identityByEmail("admin@local.test"); ok {
		t.Error("unexpected identity")
	}
}
