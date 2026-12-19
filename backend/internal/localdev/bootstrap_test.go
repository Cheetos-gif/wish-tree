package localdev

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	ddbtypes "github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	sqstypes "github.com/aws/aws-sdk-go-v2/service/sqs/types"
)

// ---------- emulator fakes ----------

type fakeDDB struct {
	mu      sync.Mutex
	tables  map[string]*dynamodb.CreateTableInput
	items   map[string]map[string]map[string]ddbtypes.AttributeValue // table -> key -> item
	down    bool
	created []string
}

func newFakeDDB() *fakeDDB {
	return &fakeDDB{tables: map[string]*dynamodb.CreateTableInput{}, items: map[string]map[string]map[string]ddbtypes.AttributeValue{}}
}

func hashKey(t *dynamodb.CreateTableInput) string {
	for _, k := range t.KeySchema {
		if k.KeyType == ddbtypes.KeyTypeHash {
			return aws.ToString(k.AttributeName)
		}
	}
	return ""
}

func sval(v ddbtypes.AttributeValue) string {
	if s, ok := v.(*ddbtypes.AttributeValueMemberS); ok {
		return s.Value
	}
	return ""
}

func (f *fakeDDB) ListTables(context.Context, *dynamodb.ListTablesInput, ...func(*dynamodb.Options)) (*dynamodb.ListTablesOutput, error) {
	if f.down {
		return nil, errors.New("connection refused")
	}
	return &dynamodb.ListTablesOutput{}, nil
}

func (f *fakeDDB) DescribeTable(_ context.Context, in *dynamodb.DescribeTableInput, _ ...func(*dynamodb.Options)) (*dynamodb.DescribeTableOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.tables[aws.ToString(in.TableName)]; !ok {
		return nil, &ddbtypes.ResourceNotFoundException{}
	}
	return &dynamodb.DescribeTableOutput{}, nil
}

func (f *fakeDDB) CreateTable(_ context.Context, in *dynamodb.CreateTableInput, _ ...func(*dynamodb.Options)) (*dynamodb.CreateTableOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	name := aws.ToString(in.TableName)
	f.tables[name] = in
	f.items[name] = map[string]map[string]ddbtypes.AttributeValue{}
	f.created = append(f.created, name)
	return &dynamodb.CreateTableOutput{}, nil
}

func (f *fakeDDB) GetItem(_ context.Context, in *dynamodb.GetItemInput, _ ...func(*dynamodb.Options)) (*dynamodb.GetItemOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	name := aws.ToString(in.TableName)
	t, ok := f.tables[name]
	if !ok {
		return nil, &ddbtypes.ResourceNotFoundException{}
	}
	return &dynamodb.GetItemOutput{Item: f.items[name][sval(in.Key[hashKey(t)])]}, nil
}

func (f *fakeDDB) PutItem(_ context.Context, in *dynamodb.PutItemInput, _ ...func(*dynamodb.Options)) (*dynamodb.PutItemOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	name := aws.ToString(in.TableName)
	t, ok := f.tables[name]
	if !ok {
		return nil, &ddbtypes.ResourceNotFoundException{}
	}
	if aws.ToString(in.ConditionExpression) != "attribute_not_exists(#k)" || in.ExpressionAttributeNames["#k"] != hashKey(t) {
		return nil, errors.New("seed must write with attribute_not_exists on the table key")
	}
	k := sval(in.Item[hashKey(t)])
	if _, exists := f.items[name][k]; exists {
		return nil, &ddbtypes.ConditionalCheckFailedException{}
	}
	f.items[name][k] = in.Item
	return &dynamodb.PutItemOutput{}, nil
}

type fakeS3 struct {
	mu      sync.Mutex
	buckets map[string]map[string]string // bucket -> key -> content type
	cors    map[string][]s3types.CORSRule
	puts    int
}

func newFakeS3() *fakeS3 {
	return &fakeS3{buckets: map[string]map[string]string{}, cors: map[string][]s3types.CORSRule{}}
}

func (f *fakeS3) ListBuckets(context.Context, *s3.ListBucketsInput, ...func(*s3.Options)) (*s3.ListBucketsOutput, error) {
	return &s3.ListBucketsOutput{}, nil
}

func (f *fakeS3) HeadBucket(_ context.Context, in *s3.HeadBucketInput, _ ...func(*s3.Options)) (*s3.HeadBucketOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.buckets[aws.ToString(in.Bucket)]; !ok {
		return nil, &s3types.NotFound{}
	}
	return &s3.HeadBucketOutput{}, nil
}

func (f *fakeS3) CreateBucket(_ context.Context, in *s3.CreateBucketInput, _ ...func(*s3.Options)) (*s3.CreateBucketOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.buckets[aws.ToString(in.Bucket)] = map[string]string{}
	return &s3.CreateBucketOutput{}, nil
}

func (f *fakeS3) PutBucketCors(_ context.Context, in *s3.PutBucketCorsInput, _ ...func(*s3.Options)) (*s3.PutBucketCorsOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cors[aws.ToString(in.Bucket)] = in.CORSConfiguration.CORSRules
	return &s3.PutBucketCorsOutput{}, nil
}

func (f *fakeS3) HeadObject(_ context.Context, in *s3.HeadObjectInput, _ ...func(*s3.Options)) (*s3.HeadObjectOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.buckets[aws.ToString(in.Bucket)][aws.ToString(in.Key)]; !ok {
		return nil, &s3types.NotFound{}
	}
	return &s3.HeadObjectOutput{}, nil
}

func (f *fakeS3) PutObject(_ context.Context, in *s3.PutObjectInput, _ ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	b, ok := f.buckets[aws.ToString(in.Bucket)]
	if !ok {
		return nil, &s3types.NoSuchBucket{}
	}
	if _, err := io.Copy(io.Discard, in.Body); err != nil {
		return nil, err
	}
	b[aws.ToString(in.Key)] = aws.ToString(in.ContentType)
	f.puts++
	return &s3.PutObjectOutput{}, nil
}

type fakeSQSAdmin struct {
	mu     sync.Mutex
	queues map[string]map[string]string // name -> attributes
}

func (f *fakeSQSAdmin) ListQueues(context.Context, *sqs.ListQueuesInput, ...func(*sqs.Options)) (*sqs.ListQueuesOutput, error) {
	return &sqs.ListQueuesOutput{}, nil
}

func queueName(url string) string { return url[strings.LastIndex(url, "/")+1:] }

func (f *fakeSQSAdmin) GetQueueUrl(_ context.Context, in *sqs.GetQueueUrlInput, _ ...func(*sqs.Options)) (*sqs.GetQueueUrlOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.queues[aws.ToString(in.QueueName)]; !ok {
		return nil, &sqstypes.QueueDoesNotExist{}
	}
	return &sqs.GetQueueUrlOutput{QueueUrl: aws.String("http://sqs:9324/000000000000/" + aws.ToString(in.QueueName))}, nil
}

func (f *fakeSQSAdmin) CreateQueue(_ context.Context, in *sqs.CreateQueueInput, _ ...func(*sqs.Options)) (*sqs.CreateQueueOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	name := aws.ToString(in.QueueName)
	f.queues[name] = map[string]string{"QueueArn": "arn:aws:sqs:ap-southeast-2:000000000000:" + name}
	return &sqs.CreateQueueOutput{QueueUrl: aws.String("http://sqs:9324/000000000000/" + name)}, nil
}

func (f *fakeSQSAdmin) GetQueueAttributes(_ context.Context, in *sqs.GetQueueAttributesInput, _ ...func(*sqs.Options)) (*sqs.GetQueueAttributesOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return &sqs.GetQueueAttributesOutput{Attributes: f.queues[queueName(aws.ToString(in.QueueUrl))]}, nil
}

func (f *fakeSQSAdmin) SetQueueAttributes(_ context.Context, in *sqs.SetQueueAttributesInput, _ ...func(*sqs.Options)) (*sqs.SetQueueAttributesOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for k, v := range in.Attributes {
		f.queues[queueName(aws.ToString(in.QueueUrl))][k] = v
	}
	return &sqs.SetQueueAttributesOutput{}, nil
}

// ---------- fixtures ----------

// writeFixtures writes files in the generator's shapes: an Open wish with a letter and a
// redacted picture, a Delivered wish with a thank-you note, a Rejected wish with no pictures.
func writeFixtures(t *testing.T, cfg Config) (fixtureDir, imageDir string) {
	t.Helper()
	fixtureDir, imageDir = t.TempDir(), t.TempDir()
	for _, f := range []string{"letter-1.png", "thank-you-note.png"} {
		if err := os.WriteFile(filepath.Join(imageDir, f), []byte("\x89PNG "+f), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s := func(v string) map[string]string { return map[string]string{"S": v} }
	n := func(v string) map[string]string { return map[string]string{"N": v} }
	put := func(item map[string]map[string]string) map[string]any {
		return map[string]any{"PutRequest": map[string]any{"Item": item}}
	}
	cdn := cfg.CDNURL()
	ngos := map[string]any{NGOsTable: []any{
		put(map[string]map[string]string{"ngoId": s("demo-ngo-1"), "name": s("Demo Shelter One"), "address": s("1 Sample Road")}),
	}}
	wishes := map[string]any{WishesTable: []any{
		put(map[string]map[string]string{
			"wishId": s("demo-wish-01"), "ngoId": s("demo-ngo-1"), "status": s("Open"), "childAge": n("9"), "giftPrice": n("450.5"),
			"originalImageKey": s("letters/demo-ngo-1/demo-01.png"), "redactedImageUrl": s(cdn + "/wishes/demo-01.png"),
		}),
		put(map[string]map[string]string{
			"wishId": s("demo-wish-02"), "ngoId": s("demo-ngo-1"), "status": s("Delivered"), "donorId": s("demo-donor-0000"),
			"originalImageKey": s("letters/demo-ngo-1/demo-02.png"), "redactedImageUrl": s(cdn + "/wishes/demo-02.png"),
			"thankYouNoteUrl": s(cdn + "/thank-you/demo-wish-02/demo-note.png"),
		}),
		put(map[string]map[string]string{
			"wishId": s("demo-wish-10"), "ngoId": s("demo-ngo-1"), "status": s("Rejected"), "rejectReason": s("unreadable"),
			"originalImageKey": s("letters/demo-ngo-1/demo-10.png"),
		}),
	}}
	uploads := strings.Join([]string{
		"letters\tletter-1.png\tletters/demo-ngo-1/demo-01.png",
		"redacted\tletter-1.png\twishes/demo-01.png",
		"letters\tletter-1.png\tletters/demo-ngo-1/demo-02.png",
		"redacted\tletter-1.png\twishes/demo-02.png",
		"redacted\tthank-you-note.png\tthank-you/demo-wish-02/demo-note.png",
		"letters\tletter-1.png\tletters/demo-ngo-1/demo-10.png",
	}, "\n") + "\n"
	for name, v := range map[string]any{"ngos.json": ngos, "wishes.json": wishes} {
		raw, _ := json.Marshal(v)
		if err := os.WriteFile(filepath.Join(fixtureDir, name), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(fixtureDir, "uploads.tsv"), []byte(uploads), 0o600); err != nil {
		t.Fatal(err)
	}
	return fixtureDir, imageDir
}

type bootEnv struct {
	cfg      Config
	ddb      *fakeDDB
	s3       *fakeS3
	sqs      *fakeSQSAdmin
	fixtures string
	images   string
	mailUp   bool
}

func newBootEnv(t *testing.T) *bootEnv {
	t.Helper()
	e := &bootEnv{cfg: testConfig(t), ddb: newFakeDDB(), s3: newFakeS3(), sqs: &fakeSQSAdmin{queues: map[string]map[string]string{}}, mailUp: true}
	mail := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !e.mailUp || r.URL.Path != "/livez" {
			http.Error(w, "down", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("ok"))
	}))
	t.Cleanup(mail.Close)
	e.cfg.MailEndpoint = mail.URL
	e.fixtures, e.images = writeFixtures(t, e.cfg)
	return e
}

func (e *bootEnv) run(t *testing.T) error {
	t.Helper()
	b := &bootstrapper{
		cfg: e.cfg, dynamo: e.ddb, s3: e.s3, sqs: e.sqs, http: http.DefaultClient,
		log: slog.New(slog.DiscardHandler), probeWait: time.Millisecond, deadline: 200 * time.Millisecond,
		sleep: func(ctx context.Context, d time.Duration) error { return sleepCtx(ctx, d) },
	}
	return b.run(context.Background(), e.fixtures, e.images)
}

// ---------- tests ----------

func TestDecodeItem(t *testing.T) {
	item, err := decodeItem(map[string]map[string]json.RawMessage{
		"wishId":    {"S": json.RawMessage(`"demo-wish-01"`)},
		"giftPrice": {"N": json.RawMessage(`"450.5"`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if sval(item["wishId"]) != "demo-wish-01" {
		t.Errorf("S: %#v", item["wishId"])
	}
	if n, ok := item["giftPrice"].(*ddbtypes.AttributeValueMemberN); !ok || n.Value != "450.5" {
		t.Errorf("N: %#v", item["giftPrice"])
	}
	for name, bad := range map[string]map[string]map[string]json.RawMessage{
		"bool":        {"x": {"BOOL": json.RawMessage(`true`)}},
		"list":        {"x": {"L": json.RawMessage(`[]`)}},
		"two types":   {"x": {"S": json.RawMessage(`"a"`), "N": json.RawMessage(`"1"`)}},
		"not number":  {"x": {"N": json.RawMessage(`"abc"`)}},
		"bare number": {"x": {"N": json.RawMessage(`12`)}},
		"empty":       {},
	} {
		if _, err := decodeItem(bad); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestBootstrapCreatesResourcesAndSeeds(t *testing.T) {
	e := newBootEnv(t)
	if err := e.run(t); err != nil {
		t.Fatal(err)
	}
	if len(e.ddb.created) != 4 {
		t.Errorf("tables %v", e.ddb.created)
	}
	wishes := e.ddb.tables[WishesTable]
	if len(wishes.GlobalSecondaryIndexes) != 3 || wishes.BillingMode != ddbtypes.BillingModePayPerRequest {
		t.Errorf("wishes table %+v", wishes)
	}
	if len(e.ddb.items[WishesTable]) != 3 || len(e.ddb.items[NGOsTable]) != 1 {
		t.Errorf("items %d wishes %d ngos", len(e.ddb.items[WishesTable]), len(e.ddb.items[NGOsTable]))
	}
	donor := e.ddb.items[DonorsTable]["demo-donor-0000"]
	if sval(donor["email"]) != "donor@local.test" || len(e.ddb.items[DonorsTable]) != 1 {
		t.Errorf("donors %v", e.ddb.items[DonorsTable])
	}
	if p, ok := e.ddb.items[WishesTable]["demo-wish-01"]["giftPrice"].(*ddbtypes.AttributeValueMemberN); !ok || p.Value != "450.5" {
		t.Errorf("number attribute %#v", p)
	}
	letters := e.s3.buckets[LettersBucket]
	redacted := e.s3.buckets[RedactedBucket]
	if len(letters) != 3 || len(redacted) != 3 || redacted["thank-you/demo-wish-02/demo-note.png"] != "image/png" {
		t.Errorf("objects letters=%v redacted=%v", letters, redacted)
	}
	rules := e.s3.cors[LettersBucket]
	if len(rules) != 1 || len(rules[0].AllowedMethods) != 1 || rules[0].AllowedMethods[0] != "POST" {
		t.Fatalf("CORS %+v", rules)
	}
	for _, o := range rules[0].AllowedOrigins {
		if o != "http://localhost:5173" && o != "http://127.0.0.1:5173" {
			t.Errorf("CORS origin %q", o)
		}
	}
	if _, ok := e.s3.cors[RedactedBucket]; ok {
		t.Error("redacted bucket accepts browser uploads")
	}
	q := e.sqs.queues[DropOffQueue]
	var redrive map[string]any
	_ = json.Unmarshal([]byte(q["RedrivePolicy"]), &redrive)
	if q["VisibilityTimeout"] != "90" || redrive["maxReceiveCount"] != float64(5) || !strings.HasSuffix(redrive["deadLetterTargetArn"].(string), ":"+DropOffDLQ) {
		t.Errorf("queue attributes %v", q)
	}
	raw, err := os.ReadFile(filepath.Clean(filepath.Join(e.cfg.StateDir, installFile)))
	if err != nil || !strings.Contains(string(raw), e.cfg.WebOrigin) {
		t.Errorf("install settings %s %v", raw, err)
	}
}

func TestSeedIsIdempotentAndKeepsLaterChanges(t *testing.T) {
	e := newBootEnv(t)
	if err := e.run(t); err != nil {
		t.Fatal(err)
	}
	// The developer claims wish 01, edits the NGO profile, and rejecting wish 10 deleted its
	// original letter.
	e.ddb.items[WishesTable]["demo-wish-01"]["status"] = &ddbtypes.AttributeValueMemberS{Value: "Claimed"}
	e.ddb.items[NGOsTable]["demo-ngo-1"]["address"] = &ddbtypes.AttributeValueMemberS{Value: "Edited address"}
	delete(e.s3.buckets[LettersBucket], "letters/demo-ngo-1/demo-10.png")
	// CORS and queue settings drifted.
	e.s3.cors[LettersBucket] = nil
	e.sqs.queues[DropOffQueue]["VisibilityTimeout"] = "5"
	puts := e.s3.puts

	if err := e.run(t); err != nil {
		t.Fatal(err)
	}
	if got := sval(e.ddb.items[WishesTable]["demo-wish-01"]["status"]); got != "Claimed" {
		t.Errorf("claim overwritten: %s", got)
	}
	if got := sval(e.ddb.items[NGOsTable]["demo-ngo-1"]["address"]); got != "Edited address" {
		t.Errorf("profile overwritten: %s", got)
	}
	if _, ok := e.s3.buckets[LettersBucket]["letters/demo-ngo-1/demo-10.png"]; ok {
		t.Error("rejected letter recreated")
	}
	if e.s3.puts != puts {
		t.Errorf("re-seed uploaded %d pictures", e.s3.puts-puts)
	}
	if len(e.s3.cors[LettersBucket]) != 1 || e.sqs.queues[DropOffQueue]["VisibilityTimeout"] != "90" {
		t.Error("CORS or queue settings not re-applied")
	}
}

func TestSeedUploadsOnlyMissingPicturesOfNewWishes(t *testing.T) {
	e := newBootEnv(t)
	if err := e.run(t); err != nil {
		t.Fatal(err)
	}
	// Wish 02 is gone (for example a fresh table) but one of its pictures is still there.
	delete(e.ddb.items[WishesTable], "demo-wish-02")
	delete(e.s3.buckets[RedactedBucket], "wishes/demo-02.png")
	puts := e.s3.puts
	if err := e.run(t); err != nil {
		t.Fatal(err)
	}
	if e.s3.puts-puts != 1 || e.ddb.items[WishesTable]["demo-wish-02"] == nil {
		t.Errorf("uploaded %d, wish %v", e.s3.puts-puts, e.ddb.items[WishesTable]["demo-wish-02"])
	}
}

func TestBootstrapRefusesAnotherOrigin(t *testing.T) {
	e := newBootEnv(t)
	if err := e.run(t); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*Config){
		func(c *Config) { c.WebOrigin = "http://localhost:15173" },
		func(c *Config) { c.S3PublicEndpoint = "http://localhost:18333" },
	} {
		cfg := e.cfg
		change(&e.cfg)
		err := e.run(t)
		if !errors.Is(err, ErrOriginChanged) || err.Error() != "Local data uses a different origin. Restore the original ports or run make reset CONFIRM=wish-tree-local." {
			t.Errorf("err %v", err)
		}
		if _, err := NewServer(context.Background(), e.cfg, slog.New(slog.DiscardHandler)); !errors.Is(err, ErrOriginChanged) {
			t.Errorf("NewServer: %v", err)
		}
		e.cfg = cfg
	}
}

func TestBootstrapNamesAServiceThatIsDown(t *testing.T) {
	e := newBootEnv(t)
	e.ddb.down = true
	if err := e.run(t); err == nil || !strings.Contains(err.Error(), "DynamoDB Local did not answer") {
		t.Errorf("dynamo down: %v", err)
	}
	e.ddb.down = false
	e.mailUp = false
	if err := e.run(t); err == nil || !strings.Contains(err.Error(), "Mailpit did not answer") {
		t.Errorf("mail down: %v", err)
	}
	if len(e.ddb.created) != 0 {
		t.Error("resources created before every service answered")
	}
}

func TestFixtureErrors(t *testing.T) {
	e := newBootEnv(t)
	if err := os.WriteFile(filepath.Join(e.fixtures, "uploads.tsv"), []byte("letters\t../x.png\tletters/a.png\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := e.run(t); err == nil || !strings.Contains(err.Error(), "unsafe") {
		t.Errorf("unsafe upload: %v", err)
	}
	e = newBootEnv(t)
	raw := `{"wish-tree-local-wishes":[{"PutRequest":{"Item":{"wishId":{"S":"x"},"tags":{"SS":["a"]}}}}]}`
	if err := os.WriteFile(filepath.Join(e.fixtures, "wishes.json"), []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := e.run(t); err == nil || !strings.Contains(err.Error(), `unsupported type "SS"`) {
		t.Errorf("unsupported type: %v", err)
	}
}

func TestLocalTablesFileMatchesPlan(t *testing.T) {
	defs, err := loadTables(testConfig(t).TablesFile)
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]dynamodb.CreateTableInput{}
	for _, d := range defs {
		byName[aws.ToString(d.TableName)] = d
	}
	w := byName[WishesTable]
	projections := map[string]ddbtypes.ProjectionType{}
	includes := map[string]int{}
	for _, g := range w.GlobalSecondaryIndexes {
		projections[aws.ToString(g.IndexName)] = g.Projection.ProjectionType
		includes[aws.ToString(g.IndexName)] = len(g.Projection.NonKeyAttributes)
	}
	if projections["status-city-index"] != ddbtypes.ProjectionTypeAll ||
		projections["ngoId-status-index"] != ddbtypes.ProjectionTypeInclude || includes["ngoId-status-index"] != 14 ||
		projections["donorId-claimedAt-index"] != ddbtypes.ProjectionTypeInclude || includes["donorId-claimedAt-index"] != 12 {
		t.Errorf("projections %v includes %v", projections, includes)
	}
	if hashKey(&w) != "wishId" || len(byName) != 4 || hashKey(ptr(byName[PushTable])) != "userId" {
		t.Errorf("tables %v", byName)
	}
}
