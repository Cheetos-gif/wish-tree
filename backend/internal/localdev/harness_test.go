package localdev

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"

	"github.com/Cheetos-gif/wish-tree/backend/internal/handler"
	"github.com/Cheetos-gif/wish-tree/backend/internal/mail"
	"github.com/Cheetos-gif/wish-tree/backend/internal/web"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// specPath is the repository's real API contract.
var specPath = filepath.Join("..", "..", "..", "openapi", "openapi.yaml")

func testConfig(t *testing.T) Config {
	t.Helper()
	cfg, err := loadConfig(func(k string) string {
		switch k {
		case "APP_ENV":
			return "local"
		case "LOCAL_STATE_DIR":
			return t.TempDir()
		case "LOCAL_SPEC_PATH":
			return specPath
		case "LOCAL_TABLES_FILE":
			return filepath.Join("..", "..", "..", "docker", "local", "dynamodb.json")
		}
		return ""
	})
	if err != nil {
		t.Fatalf("loadConfig: %v", err)
	}
	return cfg
}

// ---------- in-memory wish.Store ----------

// memStore keeps items as DynamoDB attribute maps, so the production dynamodbav tags decide
// what is stored, as with the real table.
type memStore struct {
	mu     sync.Mutex
	wishes map[string]wish.Wish
	ngos   map[string]wish.NGO
	donors map[string]wish.Donor
}

func newMemStore() *memStore {
	return &memStore{wishes: map[string]wish.Wish{}, ngos: map[string]wish.NGO{}, donors: map[string]wish.Donor{}}
}

func (m *memStore) GetWish(_ context.Context, id string) (*wish.Wish, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	w, ok := m.wishes[id]
	if !ok {
		return nil, fmt.Errorf("get wish %s: %w", id, wish.ErrNotFound)
	}
	return &w, nil
}

func (m *memStore) sorted(keep func(wish.Wish) bool) wish.Page {
	var out []wish.Wish
	for _, w := range m.wishes {
		if keep(w) {
			out = append(out, w)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].WishID < out[j].WishID })
	return wish.Page{Wishes: out}
}

func (m *memStore) ListWishes(_ context.Context, q wish.ListQuery) (wish.Page, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sorted(func(w wish.Wish) bool {
		return w.Status == q.Status && (q.City == "" || w.City == q.City)
	}), nil
}

func (m *memStore) UpdateWish(_ context.Context, u wish.Update) (*wish.Wish, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	w, ok := m.wishes[u.WishID]
	if !ok || w.Status != u.From || (u.OwnerNGOID != "" && w.NGOID != u.OwnerNGOID) {
		return nil, fmt.Errorf("update wish %s: %w", u.WishID, wish.ErrConflict)
	}
	item, err := attributevalue.MarshalMap(w)
	if err != nil {
		return nil, err
	}
	item["updatedAt"], _ = attributevalue.Marshal(u.UpdatedAt)
	if u.To != "" {
		item["status"], _ = attributevalue.Marshal(u.To)
	}
	for k, v := range u.Set {
		if item[k], err = attributevalue.Marshal(v); err != nil {
			return nil, err
		}
	}
	for _, k := range u.Remove {
		delete(item, k)
	}
	var out wish.Wish
	if err := attributevalue.UnmarshalMap(item, &out); err != nil {
		return nil, err
	}
	m.wishes[u.WishID] = out
	return &out, nil
}

func (m *memStore) GetNGO(_ context.Context, id string) (*wish.NGO, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n, ok := m.ngos[id]
	if !ok {
		return nil, fmt.Errorf("get ngo %s: %w", id, wish.ErrNotFound)
	}
	return &n, nil
}

func (m *memStore) SaveNGOProfile(_ context.Context, n wish.NGO) (*wish.NGO, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	old := m.ngos[n.NGOID]
	n.ContactEmail = old.ContactEmail
	n.CreatedAt = old.CreatedAt
	if n.CreatedAt == "" {
		n.CreatedAt = n.UpdatedAt
	}
	m.ngos[n.NGOID] = n
	return &n, nil
}

func (m *memStore) ListNGOWishes(_ context.Context, q wish.NGOListQuery) (wish.Page, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sorted(func(w wish.Wish) bool { return w.NGOID == q.NGOID && (q.Status == "" || w.Status == q.Status) }), nil
}

func (m *memStore) ListDonorWishes(_ context.Context, q wish.DonorListQuery) (wish.Page, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sorted(func(w wish.Wish) bool { return w.DonorID != nil && *w.DonorID == q.DonorID }), nil
}

func (m *memStore) GetDonor(_ context.Context, id string) (*wish.Donor, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.donors[id]
	if !ok {
		return nil, fmt.Errorf("get donor %s: %w", id, wish.ErrNotFound)
	}
	return &d, nil
}

func (m *memStore) CreateDonor(_ context.Context, d wish.Donor) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.donors[d.DonorID]; ok {
		return wish.ErrConflict
	}
	m.donors[d.DonorID] = d
	return nil
}

// ---------- other fakes ----------

type recordingMailer struct {
	mu   sync.Mutex
	sent []mail.Message
	err  error
}

func (r *recordingMailer) Send(_ context.Context, m mail.Message) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.err != nil {
		return r.err
	}
	r.sent = append(r.sent, m)
	return nil
}

type memObjects struct{ keys map[string]bool }

func (o *memObjects) Exists(_ context.Context, key string) (bool, error) { return o.keys[key], nil }
func (o *memObjects) Delete(_ context.Context, key string) error         { delete(o.keys, key); return nil }

type memLetters struct{ deleted []string }

func (l *memLetters) URL(_ context.Context, key string) (string, error) {
	return "http://localhost:8333/wish-tree-local-letters/" + key + "?X-Amz-Signature=test", nil
}
func (l *memLetters) Delete(_ context.Context, key string) error {
	l.deleted = append(l.deleted, key)
	return nil
}

type memQueue struct{ jobs []wish.DropOffJob }

func (q *memQueue) Enqueue(_ context.Context, jobs []wish.DropOffJob) (int, error) {
	q.jobs = append(q.jobs, jobs...)
	return len(jobs), nil
}

// memBucket serves the CDN test's redacted bucket and records the buckets asked for.
type memBucket struct {
	mu      sync.Mutex
	objects map[string][]byte
	asked   []string
}

func (b *memBucket) GetObject(_ context.Context, in *s3.GetObjectInput, _ ...func(*s3.Options)) (*s3.GetObjectOutput, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.asked = append(b.asked, aws.ToString(in.Bucket))
	data, ok := b.objects[aws.ToString(in.Key)]
	if !ok {
		return nil, &s3types.NoSuchKey{}
	}
	return &s3.GetObjectOutput{
		Body:          io.NopCloser(bytes.NewReader(data)),
		ContentType:   aws.String("image/png"),
		ContentLength: aws.Int64(int64(len(data))),
	}, nil
}

// ---------- the composed local API ----------

type harness struct {
	t       *testing.T
	cfg     Config
	store   *memStore
	mailer  *recordingMailer
	letters *memLetters
	queue   *memQueue
	bucket  *memBucket
	sess    *sessions
	logs    *bytes.Buffer
	srv     *httptest.Server
	now     time.Time
}

func ptr[T any](v T) *T { return &v }

// newHarness composes the production handlers and wish service with in-memory storage behind
// the local router, exactly as NewServer does with the emulators.
func newHarness(t *testing.T) *harness {
	t.Helper()
	h := &harness{
		t:       t,
		cfg:     testConfig(t),
		store:   newMemStore(),
		mailer:  &recordingMailer{},
		letters: &memLetters{},
		queue:   &memQueue{},
		bucket:  &memBucket{objects: map[string][]byte{"wishes/demo-01.png": []byte("\x89PNG fixture")}},
		logs:    &bytes.Buffer{},
		now:     time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC),
	}
	log := slog.New(slog.NewJSONHandler(h.logs, nil))
	var err error
	h.sess, err = openSessions(h.cfg.StateDir, func() time.Time { return h.now })
	if err != nil {
		t.Fatal(err)
	}
	h.seed()
	svc := wish.NewService(h.store, h.mailer, &memObjects{keys: map[string]bool{}}, h.cfg.CDNURL(),
		wish.WithLogger(log), wish.WithLetters(h.letters), wish.WithDropOffQueue(h.queue))
	presign := s3.NewPresignClient(s3.NewFromConfig(awsConfig(newHTTPClient()), func(o *s3.Options) {
		o.BaseEndpoint = aws.String(h.cfg.S3PublicEndpoint)
		o.UsePathStyle = true
	}))
	api := handler.New(handler.Deps{
		Wishes: svc, Presigner: presign, LettersBucket: h.cfg.LettersBucket,
		Web: web.Responder{AllowOrigin: h.cfg.WebOrigin, Log: log},
	})
	h.srv = h.serve(operations(api), log)
	return h
}

func (h *harness) serve(ops map[string]operation, log *slog.Logger) *httptest.Server {
	h.t.Helper()
	doc, err := loadSpec(context.Background(), h.cfg.SpecPath)
	if err != nil {
		h.t.Fatal(err)
	}
	rt := &router{cfg: h.cfg, api: ops, sessions: h.sess, objects: h.bucket, log: log}
	mux, err := rt.buildRoutes(doc)
	if err != nil {
		h.t.Fatal(err)
	}
	srv := httptest.NewServer(mux)
	h.t.Cleanup(srv.Close)
	return srv
}

// seed stores the shape of the real fixtures: NGO 1 with an address, NGO 2 and 3, and wishes
// in each state, including private fields that public views must hide.
func (h *harness) seed() {
	cdn := h.cfg.CDNURL()
	for _, n := range []wish.NGO{
		{NGOID: "demo-ngo-1", Name: "Demo Shelter One", City: "Siliguri", ContactEmail: "ngo1@local.test", Address: "1 Sample Road", CreatedAt: "2026-12-01T00:00:00Z"},
		{NGOID: "demo-ngo-2", Name: "Demo Shelter Two", City: "Pune", ContactEmail: "ngo2@local.test", Address: "2 Sample Road", CreatedAt: "2026-12-01T00:00:00Z"},
	} {
		h.store.ngos[n.NGOID] = n
	}
	h.store.donors["demo-donor-0000"] = wish.Donor{DonorID: "demo-donor-0000", Name: "Demo Donor", Email: "donor@local.test", CreatedAt: "2026-12-17T00:00:00Z"}
	add := func(id, ngo string, st wish.Status, donor *string) {
		h.store.wishes[id] = wish.Wish{
			WishID: id, NGOID: ngo, Status: st, City: "Siliguri", WishText: "A fixture wish",
			ChildAge: ptr(9), GiftIdea: ptr("Paint set"), GiftPrice: ptr(450.0),
			OriginalImageKey: "letters/" + ngo + "/" + id + ".png",
			RedactedImageURL: ptr(cdn + "/wishes/" + id + ".png"),
			DonorID:          donor, CreatedAt: "2026-12-01T00:00:00Z", UpdatedAt: "2026-12-01T00:00:00Z",
		}
	}
	add("demo-wish-01", "demo-ngo-1", wish.PendingReview, nil)
	add("demo-wish-02", "demo-ngo-1", wish.PendingReview, nil)
	add("demo-wish-03", "demo-ngo-1", wish.Open, nil)
	add("demo-wish-04", "demo-ngo-1", wish.Claimed, ptr("demo-donor-0000"))
	add("demo-wish-05", "demo-ngo-2", wish.Open, nil)
	add("demo-wish-06", "demo-ngo-2", wish.PendingReview, nil)
	h.store.wishes["demo-wish-04"] = func() wish.Wish {
		w := h.store.wishes["demo-wish-04"]
		w.ClaimedAt = ptr("2026-12-10T00:00:00Z")
		return w
	}()
}

// token signs in as a fixed identity.
func (h *harness) token(email string) string {
	h.t.Helper()
	id, ok := identityByEmail(email)
	if !ok {
		h.t.Fatalf("no identity %s", email)
	}
	tok, _, err := h.sess.create(id)
	if err != nil {
		h.t.Fatal(err)
	}
	return tok
}

type result struct {
	status int
	header http.Header
	body   string
}

func (h *harness) do(method, path, token, body string, headers ...string) result {
	h.t.Helper()
	req, err := http.NewRequest(method, h.srv.URL+path, strings.NewReader(body))
	if err != nil {
		h.t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", token)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	res, err := h.srv.Client().Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	b, _ := io.ReadAll(res.Body)
	return result{status: res.StatusCode, header: res.Header, body: string(b)}
}
