package localdev

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Cheetos-gif/wish-tree/backend/internal/auth"
)

// identity is one fixed local account. Only these exist; there is no sign-up or password.
type identity struct {
	Email string
	Sub   string
	Name  string
	Group auth.Group
	NGOID string
}

// identities are the local accounts. The first donor is the fixtures' DEMO_DONOR; the second
// has no donor record yet, so its first claim creates one as in production.
var identities = []identity{
	{Email: "donor@local.test", Sub: "demo-donor-0000", Name: "Demo Donor", Group: auth.Donor},
	{Email: "donor2@local.test", Sub: "demo-donor-0001", Name: "Second Demo Donor", Group: auth.Donor},
	{Email: "ngo1@local.test", Sub: "local-ngo-staff-1", Name: "Demo NGO staff 1", Group: auth.NGO, NGOID: "demo-ngo-1"},
	{Email: "ngo2@local.test", Sub: "local-ngo-staff-2", Name: "Demo NGO staff 2", Group: auth.NGO, NGOID: "demo-ngo-2"},
	{Email: "ngo3@local.test", Sub: "local-ngo-staff-3", Name: "Demo NGO staff 3", Group: auth.NGO, NGOID: "demo-ngo-3"},
}

func identityByEmail(email string) (identity, bool) {
	email = strings.ToLower(strings.TrimSpace(email))
	for _, id := range identities {
		if id.Email == email {
			return id, true
		}
	}
	return identity{}, false
}

// claims are the authorizer claims the handlers read, built only from the server's session.
func (id identity) claims() map[string]any {
	c := map[string]any{
		"sub":            id.Sub,
		"email":          id.Email,
		"name":           id.Name,
		"cognito:groups": string(id.Group),
	}
	if id.NGOID != "" {
		c["custom:ngoId"] = id.NGOID
	}
	return c
}

const (
	// sessionTTL is how long a local session lasts.
	sessionTTL = 8 * time.Hour
	// maxSessions bounds the stored sessions; the oldest are dropped first.
	maxSessions = 256
	sessionFile = "sessions.json"
)

// ErrCorruptState means a persisted state file could not be read. Startup fails rather than
// carrying on with an empty, unauthenticated state.
var ErrCorruptState = errors.New("local state is corrupt")

type storedSession struct {
	// Hash is the SHA-256 of the token; the token itself is never written to disk.
	Hash      string    `json:"hash"`
	Email     string    `json:"email"`
	ExpiresAt time.Time `json:"expiresAt"`
	CreatedAt time.Time `json:"createdAt"`
}

type sessionFileV1 struct {
	Version  int             `json:"version"`
	Sessions []storedSession `json:"sessions"`
}

// sessions are opaque random tokens, persisted (hashed) in the API state volume so they
// survive reloads and restarts.
type sessions struct {
	mu   sync.Mutex
	path string
	now  func() time.Time
	byID map[string]storedSession
}

func openSessions(stateDir string, now func() time.Time) (*sessions, error) {
	s := &sessions{path: filepath.Join(stateDir, sessionFile), now: now, byID: map[string]storedSession{}}
	raw, err := os.ReadFile(filepath.Clean(s.path))
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read local sessions: %w", err)
	}
	var f sessionFileV1
	if err := json.Unmarshal(raw, &f); err != nil || f.Version != 1 {
		return nil, fmt.Errorf("%w: %s cannot be read. Run make reset CONFIRM=wish-tree-local to start over", ErrCorruptState, sessionFile)
	}
	for _, st := range f.Sessions {
		if _, ok := identityByEmail(st.Email); !ok || len(st.Hash) != sha256.Size*2 {
			return nil, fmt.Errorf("%w: %s holds an unknown session. Run make reset CONFIRM=wish-tree-local to start over", ErrCorruptState, sessionFile)
		}
		if st.ExpiresAt.After(now()) {
			s.byID[st.Hash] = st
		}
	}
	return s, nil
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// create starts a session for id and returns its token.
func (s *sessions) create(id identity) (string, time.Time, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", time.Time{}, fmt.Errorf("local session token: %w", err)
	}
	token := "local." + base64.RawURLEncoding.EncodeToString(buf)
	now := s.now()
	st := storedSession{Hash: hashToken(token), Email: id.Email, ExpiresAt: now.Add(sessionTTL), CreatedAt: now}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked()
	s.byID[st.Hash] = st
	for len(s.byID) > maxSessions {
		s.dropOldestLocked()
	}
	if err := s.saveLocked(); err != nil {
		delete(s.byID, st.Hash)
		return "", time.Time{}, err
	}
	return token, st.ExpiresAt, nil
}

// lookup returns the identity and expiry for a token, or false when it is unknown or expired.
func (s *sessions) lookup(token string) (identity, time.Time, bool) {
	if token == "" {
		return identity{}, time.Time{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, ok := s.byID[hashToken(token)]
	if !ok || !st.ExpiresAt.After(s.now()) {
		return identity{}, time.Time{}, false
	}
	id, ok := identityByEmail(st.Email)
	return id, st.ExpiresAt, ok
}

// revoke ends a session. Unknown tokens are ignored.
func (s *sessions) revoke(token string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	h := hashToken(token)
	if _, ok := s.byID[h]; !ok {
		return nil
	}
	delete(s.byID, h)
	return s.saveLocked()
}

func (s *sessions) pruneLocked() {
	now := s.now()
	for h, st := range s.byID {
		if !st.ExpiresAt.After(now) {
			delete(s.byID, h)
		}
	}
}

func (s *sessions) dropOldestLocked() {
	var oldest string
	for h, st := range s.byID {
		if oldest == "" || st.CreatedAt.Before(s.byID[oldest].CreatedAt) {
			oldest = h
		}
	}
	delete(s.byID, oldest)
}

// saveLocked writes the sessions with mode 0600 and replaces the file atomically.
func (s *sessions) saveLocked() error {
	f := sessionFileV1{Version: 1, Sessions: make([]storedSession, 0, len(s.byID))}
	for _, st := range s.byID {
		f.Sessions = append(f.Sessions, st)
	}
	sort.Slice(f.Sessions, func(i, j int) bool { return f.Sessions[i].Hash < f.Sessions[j].Hash })
	raw, err := json.Marshal(f)
	if err != nil {
		return fmt.Errorf("encode local sessions: %w", err)
	}
	return writeFileAtomic(s.path, raw)
}

// writeFileAtomic writes data to a temporary file in the same folder, then renames it.
func writeFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("write %s: %w", filepath.Base(path), err)
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".*")
	if err != nil {
		return fmt.Errorf("write %s: %w", filepath.Base(path), err)
	}
	name := tmp.Name()
	cleanup := func() { _ = os.Remove(name) }
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("write %s: %w", filepath.Base(path), err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("write %s: %w", filepath.Base(path), err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("write %s: %w", filepath.Base(path), err)
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return fmt.Errorf("write %s: %w", filepath.Base(path), err)
	}
	if err := os.Rename(name, path); err != nil {
		cleanup()
		return fmt.Errorf("write %s: %w", filepath.Base(path), err)
	}
	return nil
}
