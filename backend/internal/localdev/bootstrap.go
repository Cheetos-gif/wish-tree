package localdev

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	ddbtypes "github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	sqstypes "github.com/aws/aws-sdk-go-v2/service/sqs/types"
	"github.com/aws/smithy-go"
)

const (
	// startupDeadline bounds how long init waits for the emulators.
	startupDeadline = 60 * time.Second
	installFile     = "install.json"
	// queueVisibility and maxReceives match the production queue.
	queueVisibility = "90"
	maxReceives     = 5
)

// ErrOriginChanged is returned when the local data was created for other ports.
var ErrOriginChanged = errors.New("Local data uses a different origin. Restore the original ports or run make reset CONFIRM=wish-tree-local.") //nolint:staticcheck // shown to the developer as is

type bootstrapDynamo interface {
	ListTables(ctx context.Context, in *dynamodb.ListTablesInput, optFns ...func(*dynamodb.Options)) (*dynamodb.ListTablesOutput, error)
	DescribeTable(ctx context.Context, in *dynamodb.DescribeTableInput, optFns ...func(*dynamodb.Options)) (*dynamodb.DescribeTableOutput, error)
	CreateTable(ctx context.Context, in *dynamodb.CreateTableInput, optFns ...func(*dynamodb.Options)) (*dynamodb.CreateTableOutput, error)
	GetItem(ctx context.Context, in *dynamodb.GetItemInput, optFns ...func(*dynamodb.Options)) (*dynamodb.GetItemOutput, error)
	PutItem(ctx context.Context, in *dynamodb.PutItemInput, optFns ...func(*dynamodb.Options)) (*dynamodb.PutItemOutput, error)
}

type bootstrapS3 interface {
	ListBuckets(ctx context.Context, in *s3.ListBucketsInput, optFns ...func(*s3.Options)) (*s3.ListBucketsOutput, error)
	HeadBucket(ctx context.Context, in *s3.HeadBucketInput, optFns ...func(*s3.Options)) (*s3.HeadBucketOutput, error)
	CreateBucket(ctx context.Context, in *s3.CreateBucketInput, optFns ...func(*s3.Options)) (*s3.CreateBucketOutput, error)
	PutBucketCors(ctx context.Context, in *s3.PutBucketCorsInput, optFns ...func(*s3.Options)) (*s3.PutBucketCorsOutput, error)
	HeadObject(ctx context.Context, in *s3.HeadObjectInput, optFns ...func(*s3.Options)) (*s3.HeadObjectOutput, error)
	PutObject(ctx context.Context, in *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error)
}

type bootstrapSQS interface {
	ListQueues(ctx context.Context, in *sqs.ListQueuesInput, optFns ...func(*sqs.Options)) (*sqs.ListQueuesOutput, error)
	GetQueueUrl(ctx context.Context, in *sqs.GetQueueUrlInput, optFns ...func(*sqs.Options)) (*sqs.GetQueueUrlOutput, error)
	CreateQueue(ctx context.Context, in *sqs.CreateQueueInput, optFns ...func(*sqs.Options)) (*sqs.CreateQueueOutput, error)
	GetQueueAttributes(ctx context.Context, in *sqs.GetQueueAttributesInput, optFns ...func(*sqs.Options)) (*sqs.GetQueueAttributesOutput, error)
	SetQueueAttributes(ctx context.Context, in *sqs.SetQueueAttributesInput, optFns ...func(*sqs.Options)) (*sqs.SetQueueAttributesOutput, error)
}

// bootstrapper creates the local resources and inserts the fixtures that are missing.
type bootstrapper struct {
	cfg       Config
	dynamo    bootstrapDynamo
	s3        bootstrapS3
	sqs       bootstrapSQS
	http      *http.Client
	log       *slog.Logger
	sleep     func(context.Context, time.Duration) error
	probeWait time.Duration
	deadline  time.Duration
}

// Bootstrap waits for the emulators, creates missing tables, buckets and queues, re-applies
// bucket CORS and queue attributes, and inserts fixtures that do not exist yet. Existing items
// are never overwritten, so claims, reviews, profile edits and deleted originals survive.
// fixtureDir holds the generator's ngos.json, wishes.json and uploads.tsv; imageDir holds the
// pictures named in uploads.tsv.
func Bootstrap(ctx context.Context, cfg Config, fixtureDir, imageDir string) error {
	c, err := newClients(cfg)
	if err != nil {
		return err
	}
	b := &bootstrapper{
		cfg: cfg, dynamo: c.dynamo, s3: c.s3, sqs: c.sqs, http: c.http,
		log: slog.Default(), sleep: sleepCtx, probeWait: time.Second, deadline: startupDeadline,
	}
	return b.run(ctx, fixtureDir, imageDir)
}

func (b *bootstrapper) run(ctx context.Context, fixtureDir, imageDir string) error {
	if err := checkInstall(b.cfg); err != nil {
		return err
	}
	fx, err := loadFixtures(fixtureDir, imageDir)
	if err != nil {
		return err
	}
	if err := b.waitForServices(ctx); err != nil {
		return err
	}
	if err := b.ensureTables(ctx); err != nil {
		return err
	}
	if err := b.ensureBuckets(ctx); err != nil {
		return err
	}
	if err := b.ensureQueues(ctx); err != nil {
		return err
	}
	if err := b.seed(ctx, fx); err != nil {
		return err
	}
	if err := saveInstall(b.cfg); err != nil {
		return err
	}
	b.log.InfoContext(ctx, "local data ready")
	return nil
}

// ---------- installation settings ----------

type installSettings struct {
	WebOrigin        string `json:"webOrigin"`
	S3PublicEndpoint string `json:"s3PublicEndpoint"`
}

// checkInstall fails when the stored data was made for other browser-facing origins. Stored
// URLs are never rewritten.
func checkInstall(cfg Config) error {
	raw, err := os.ReadFile(filepath.Clean(filepath.Join(cfg.StateDir, installFile)))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read local install settings: %w", err)
	}
	var s installSettings
	if err := json.Unmarshal(raw, &s); err != nil || s.WebOrigin == "" {
		return fmt.Errorf("%w: %s cannot be read. Run make reset CONFIRM=wish-tree-local to start over", ErrCorruptState, installFile)
	}
	if s.WebOrigin != cfg.WebOrigin || s.S3PublicEndpoint != cfg.S3PublicEndpoint {
		return ErrOriginChanged
	}
	return nil
}

func saveInstall(cfg Config) error {
	if err := os.MkdirAll(cfg.StateDir, 0o700); err != nil {
		return fmt.Errorf("create local state folder: %w", err)
	}
	raw, err := json.Marshal(installSettings{WebOrigin: cfg.WebOrigin, S3PublicEndpoint: cfg.S3PublicEndpoint})
	if err != nil {
		return fmt.Errorf("encode local install settings: %w", err)
	}
	return writeFileAtomic(filepath.Join(cfg.StateDir, installFile), raw)
}

// ---------- readiness ----------

// waitForServices calls each emulator until it answers, within one overall deadline. A service
// that never answers fails init by name.
func (b *bootstrapper) waitForServices(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, b.deadline)
	defer cancel()
	probes := []struct {
		name  string
		probe func(context.Context) error
	}{
		{"DynamoDB Local", func(ctx context.Context) error {
			_, err := b.dynamo.ListTables(ctx, &dynamodb.ListTablesInput{Limit: aws.Int32(1)})
			return err
		}},
		{"S3 (SeaweedFS)", func(ctx context.Context) error {
			_, err := b.s3.ListBuckets(ctx, &s3.ListBucketsInput{})
			return err
		}},
		{"SQS (ElasticMQ)", func(ctx context.Context) error {
			_, err := b.sqs.ListQueues(ctx, &sqs.ListQueuesInput{})
			return err
		}},
		{"Mailpit", b.probeMail},
	}
	for _, p := range probes {
		var last error
		for {
			attempt, cancelAttempt := context.WithTimeout(ctx, 5*time.Second)
			last = p.probe(attempt)
			cancelAttempt()
			if last == nil {
				break
			}
			if ctx.Err() != nil || b.sleep(ctx, b.probeWait) != nil {
				return fmt.Errorf("%s did not answer within %s: %w", p.name, b.deadline, last)
			}
		}
	}
	return nil
}

func (b *bootstrapper) probeMail(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, b.cfg.MailEndpoint+"/livez", nil)
	if err != nil {
		return err
	}
	res, err := b.http.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4<<10))
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("status %d", res.StatusCode)
	}
	return nil
}

// ---------- resources ----------

type tablesFile struct {
	Tables []dynamodb.CreateTableInput `json:"tables"`
}

func loadTables(file string) ([]dynamodb.CreateTableInput, error) {
	raw, err := os.ReadFile(filepath.Clean(file))
	if err != nil {
		return nil, fmt.Errorf("read table definitions: %w", err)
	}
	var f tablesFile
	if err := json.Unmarshal(raw, &f); err != nil {
		return nil, fmt.Errorf("parse table definitions %s: %w", filepath.Base(file), err)
	}
	if len(f.Tables) != 4 {
		return nil, fmt.Errorf("table definitions: want 4 tables, got %d", len(f.Tables))
	}
	return f.Tables, nil
}

func (b *bootstrapper) ensureTables(ctx context.Context) error {
	defs, err := loadTables(b.cfg.TablesFile)
	if err != nil {
		return err
	}
	want := map[string]bool{b.cfg.Tables.Wishes: true, b.cfg.Tables.NGOs: true, b.cfg.Tables.Donors: true, PushTable: true}
	for i := range defs {
		def := defs[i]
		name := aws.ToString(def.TableName)
		if !want[name] {
			return fmt.Errorf("table definitions: unexpected table %q", name)
		}
		_, err := b.dynamo.DescribeTable(ctx, &dynamodb.DescribeTableInput{TableName: def.TableName})
		if err == nil {
			continue
		}
		var nf *ddbtypes.ResourceNotFoundException
		if !errors.As(err, &nf) {
			return fmt.Errorf("check table %s: %w", name, err)
		}
		if _, err := b.dynamo.CreateTable(ctx, &def); err != nil {
			var inUse *ddbtypes.ResourceInUseException
			if !errors.As(err, &inUse) {
				return fmt.Errorf("create table %s: %w", name, err)
			}
		}
		b.log.InfoContext(ctx, "created local table", "table", name)
	}
	return nil
}

// corsOrigins are the loopback spellings of the web origin, so the presigned upload form
// works whether the page is opened on localhost or 127.0.0.1.
func (b *bootstrapper) corsOrigins() []string {
	var out []string
	for o := range b.cfg.loopbackOrigins() {
		if !strings.Contains(o, "[::1]") {
			out = append(out, o)
		}
	}
	sort.Strings(out)
	return out
}

func (b *bootstrapper) ensureBuckets(ctx context.Context) error {
	for _, bucket := range []string{b.cfg.LettersBucket, b.cfg.RedactedBucket} {
		_, err := b.s3.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String(bucket)})
		if err != nil {
			if !isNotFound(err) {
				return fmt.Errorf("check bucket %s: %w", bucket, err)
			}
			if _, err := b.s3.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(bucket)}); err != nil {
				var owned *s3types.BucketAlreadyOwnedByYou
				if !errors.As(err, &owned) {
					return fmt.Errorf("create bucket %s: %w", bucket, err)
				}
			}
			b.log.InfoContext(ctx, "created local bucket", "bucket", bucket)
		}
	}
	// Only the letters bucket takes browser uploads, and only by POST from the web origin.
	_, err := b.s3.PutBucketCors(ctx, &s3.PutBucketCorsInput{
		Bucket: aws.String(b.cfg.LettersBucket),
		CORSConfiguration: &s3types.CORSConfiguration{CORSRules: []s3types.CORSRule{{
			AllowedMethods: []string{http.MethodPost},
			AllowedOrigins: b.corsOrigins(),
			AllowedHeaders: []string{"*"},
			MaxAgeSeconds:  aws.Int32(600),
		}}},
	})
	if err != nil {
		return fmt.Errorf("set CORS on %s: %w", b.cfg.LettersBucket, err)
	}
	return nil
}

func (b *bootstrapper) queueURL(ctx context.Context, name string) (string, error) {
	out, err := b.sqs.GetQueueUrl(ctx, &sqs.GetQueueUrlInput{QueueName: aws.String(name)})
	if err == nil {
		return aws.ToString(out.QueueUrl), nil
	}
	var missing *sqstypes.QueueDoesNotExist
	var ae smithy.APIError
	if !errors.As(err, &missing) && (!errors.As(err, &ae) || !strings.Contains(ae.ErrorCode(), "NonExistentQueue")) {
		return "", fmt.Errorf("find queue %s: %w", name, err)
	}
	created, err := b.sqs.CreateQueue(ctx, &sqs.CreateQueueInput{QueueName: aws.String(name)})
	if err != nil {
		return "", fmt.Errorf("create queue %s: %w", name, err)
	}
	b.log.InfoContext(ctx, "created local queue", "queue", name)
	return aws.ToString(created.QueueUrl), nil
}

// ensureQueues creates the queue and its DLQ if needed and re-applies the production
// visibility timeout and redrive policy.
func (b *bootstrapper) ensureQueues(ctx context.Context) error {
	dlqURL, err := b.queueURL(ctx, b.cfg.DLQ)
	if err != nil {
		return err
	}
	queueURL, err := b.queueURL(ctx, b.cfg.Queue)
	if err != nil {
		return err
	}
	attrs, err := b.sqs.GetQueueAttributes(ctx, &sqs.GetQueueAttributesInput{
		QueueUrl:       aws.String(dlqURL),
		AttributeNames: []sqstypes.QueueAttributeName{sqstypes.QueueAttributeNameQueueArn},
	})
	if err != nil {
		return fmt.Errorf("read queue %s: %w", b.cfg.DLQ, err)
	}
	dlqARN := attrs.Attributes[string(sqstypes.QueueAttributeNameQueueArn)]
	if dlqARN == "" {
		return fmt.Errorf("queue %s has no ARN", b.cfg.DLQ)
	}
	redrive, err := json.Marshal(map[string]any{"deadLetterTargetArn": dlqARN, "maxReceiveCount": maxReceives})
	if err != nil {
		return fmt.Errorf("encode redrive policy: %w", err)
	}
	_, err = b.sqs.SetQueueAttributes(ctx, &sqs.SetQueueAttributesInput{
		QueueUrl: aws.String(queueURL),
		Attributes: map[string]string{
			string(sqstypes.QueueAttributeNameVisibilityTimeout): queueVisibility,
			string(sqstypes.QueueAttributeNameRedrivePolicy):     string(redrive),
		},
	})
	if err != nil {
		return fmt.Errorf("configure queue %s: %w", b.cfg.Queue, err)
	}
	return nil
}

// ---------- fixtures ----------

type upload struct {
	kind string // "letters" or "redacted"
	file string // path under imageDir
	key  string
}

type fixtures struct {
	ngos   []map[string]ddbtypes.AttributeValue
	wishes []map[string]ddbtypes.AttributeValue
	// uploads by bucket kind and key.
	uploads  map[string]upload
	imageDir string
}

// fixtureItems is the generator's batch-write shape: {table: [{PutRequest: {Item: {...}}}]}.
type fixtureItems map[string][]struct {
	PutRequest struct {
		Item map[string]map[string]json.RawMessage `json:"Item"`
	} `json:"PutRequest"`
}

func loadFixtures(dir, imageDir string) (*fixtures, error) {
	ngos, err := readItems(filepath.Join(dir, "ngos.json"), NGOsTable)
	if err != nil {
		return nil, err
	}
	wishes, err := readItems(filepath.Join(dir, "wishes.json"), WishesTable)
	if err != nil {
		return nil, err
	}
	ups, err := readUploads(filepath.Join(dir, "uploads.tsv"), imageDir)
	if err != nil {
		return nil, err
	}
	return &fixtures{ngos: ngos, wishes: wishes, uploads: ups, imageDir: imageDir}, nil
}

func readItems(file, table string) ([]map[string]ddbtypes.AttributeValue, error) {
	raw, err := os.ReadFile(filepath.Clean(file))
	if err != nil {
		return nil, fmt.Errorf("read fixture %s: %w", filepath.Base(file), err)
	}
	var doc fixtureItems
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("fixture %s: %w", filepath.Base(file), err)
	}
	reqs, ok := doc[table]
	if !ok || len(doc) != 1 {
		return nil, fmt.Errorf("fixture %s: want items for table %s only", filepath.Base(file), table)
	}
	out := make([]map[string]ddbtypes.AttributeValue, 0, len(reqs))
	for i, r := range reqs {
		item, err := decodeItem(r.PutRequest.Item)
		if err != nil {
			return nil, fmt.Errorf("fixture %s item %d: %w", filepath.Base(file), i+1, err)
		}
		out = append(out, item)
	}
	return out, nil
}

// decodeItem turns the generator's {"S": "..."} / {"N": "..."} attribute values into SDK
// values. Any other type is a fixture error.
func decodeItem(raw map[string]map[string]json.RawMessage) (map[string]ddbtypes.AttributeValue, error) {
	if len(raw) == 0 {
		return nil, errors.New("empty item")
	}
	item := make(map[string]ddbtypes.AttributeValue, len(raw))
	for name, v := range raw {
		if len(v) != 1 {
			return nil, fmt.Errorf("attribute %q: want exactly one type", name)
		}
		for typ, val := range v {
			if typ != "S" && typ != "N" {
				return nil, fmt.Errorf("attribute %q: unsupported type %q (fixtures use S and N only)", name, typ)
			}
			var s string
			if err := json.Unmarshal(val, &s); err != nil {
				return nil, fmt.Errorf("attribute %q: %s value must be a string", name, typ)
			}
			switch typ {
			case "S":
				item[name] = &ddbtypes.AttributeValueMemberS{Value: s}
			case "N":
				if !isNumber(s) {
					return nil, fmt.Errorf("attribute %q: %q is not a number", name, s)
				}
				item[name] = &ddbtypes.AttributeValueMemberN{Value: s}
			}
		}
	}
	return item, nil
}

func isNumber(s string) bool {
	f := json.Number(s)
	_, err := f.Float64()
	return err == nil && s != ""
}

func readUploads(file, imageDir string) (map[string]upload, error) {
	f, err := os.Open(filepath.Clean(file))
	if err != nil {
		return nil, fmt.Errorf("read fixture uploads.tsv: %w", err)
	}
	defer func() { _ = f.Close() }()
	out := map[string]upload{}
	sc := bufio.NewScanner(f)
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimRight(sc.Text(), "\r")
		if line == "" {
			continue
		}
		parts := strings.Split(line, "\t")
		if len(parts) != 3 {
			return nil, fmt.Errorf("uploads.tsv line %d: want kind, file, key", n)
		}
		u := upload{kind: parts[0], file: parts[1], key: parts[2]}
		if u.kind != "letters" && u.kind != "redacted" {
			return nil, fmt.Errorf("uploads.tsv line %d: unknown bucket kind %q", n, u.kind)
		}
		if filepath.Base(u.file) != u.file || path.Clean(u.key) != u.key || strings.HasPrefix(u.key, "/") || strings.Contains(u.key, "..") {
			return nil, fmt.Errorf("uploads.tsv line %d: unsafe file or key", n)
		}
		if _, err := os.Stat(filepath.Join(imageDir, u.file)); err != nil {
			return nil, fmt.Errorf("uploads.tsv line %d: picture %s is missing", n, u.file)
		}
		out[u.kind+"/"+u.key] = u
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("read fixture uploads.tsv: %w", err)
	}
	return out, nil
}

func stringAttr(item map[string]ddbtypes.AttributeValue, name string) string {
	if v, ok := item[name].(*ddbtypes.AttributeValueMemberS); ok {
		return v.Value
	}
	return ""
}

// uploadsFor lists the fixture pictures one wish refers to: its original letter, its redacted
// picture and its thank-you note.
func (b *bootstrapper) uploadsFor(fx *fixtures, item map[string]ddbtypes.AttributeValue) ([]upload, error) {
	var refs []string
	if k := stringAttr(item, "originalImageKey"); k != "" {
		refs = append(refs, "letters/"+k)
	}
	prefix := b.cfg.CDNURL() + "/"
	for _, attr := range []string{"redactedImageUrl", "thankYouNoteUrl"} {
		u := stringAttr(item, attr)
		if u == "" {
			continue
		}
		if !strings.HasPrefix(u, prefix) {
			return nil, fmt.Errorf("fixture %s: %s is not under the local CDN %s", stringAttr(item, "wishId"), attr, prefix)
		}
		refs = append(refs, "redacted/"+strings.TrimPrefix(u, prefix))
	}
	var out []upload
	for _, ref := range refs {
		if u, ok := fx.uploads[ref]; ok {
			out = append(out, u)
		}
	}
	return out, nil
}

func (b *bootstrapper) bucketFor(kind string) string {
	if kind == "letters" {
		return b.cfg.LettersBucket
	}
	return b.cfg.RedactedBucket
}

// seed inserts NGOs, the demo donor and wishes that do not exist yet. An existing wish is
// skipped together with its pictures, so a rejected letter's deleted original stays deleted.
func (b *bootstrapper) seed(ctx context.Context, fx *fixtures) error {
	referenced := map[string]bool{}
	for _, item := range fx.wishes {
		ups, err := b.uploadsFor(fx, item)
		if err != nil {
			return err
		}
		for _, u := range ups {
			referenced[u.kind+"/"+u.key] = true
		}
	}
	for ref := range fx.uploads {
		if !referenced[ref] {
			return fmt.Errorf("uploads.tsv lists %s, which no fixture wish refers to", ref)
		}
	}

	inserted := 0
	for _, item := range fx.ngos {
		ok, err := b.putIfAbsent(ctx, b.cfg.Tables.NGOs, "ngoId", item)
		if err != nil {
			return err
		}
		if ok {
			inserted++
		}
	}
	donor := map[string]ddbtypes.AttributeValue{
		"donorId":   &ddbtypes.AttributeValueMemberS{Value: identities[0].Sub},
		"name":      &ddbtypes.AttributeValueMemberS{Value: identities[0].Name},
		"email":     &ddbtypes.AttributeValueMemberS{Value: identities[0].Email},
		"createdAt": &ddbtypes.AttributeValueMemberS{Value: "2026-12-17T00:00:00Z"},
	}
	if ok, err := b.putIfAbsent(ctx, b.cfg.Tables.Donors, "donorId", donor); err != nil {
		return err
	} else if ok {
		inserted++
	}
	for _, item := range fx.wishes {
		id := stringAttr(item, "wishId")
		if id == "" {
			return errors.New("fixture wish without a wishId")
		}
		existing, err := b.dynamo.GetItem(ctx, &dynamodb.GetItemInput{
			TableName:      aws.String(b.cfg.Tables.Wishes),
			Key:            map[string]ddbtypes.AttributeValue{"wishId": item["wishId"]},
			ConsistentRead: aws.Bool(true),
		})
		if err != nil {
			return fmt.Errorf("check fixture wish %s: %w", id, err)
		}
		if len(existing.Item) > 0 {
			continue // keep later edits and deletions
		}
		ups, err := b.uploadsFor(fx, item)
		if err != nil {
			return err
		}
		for _, u := range ups {
			if err := b.uploadIfMissing(ctx, fx.imageDir, u); err != nil {
				return err
			}
		}
		ok, err := b.putIfAbsent(ctx, b.cfg.Tables.Wishes, "wishId", item)
		if err != nil {
			return err
		}
		if ok {
			inserted++
		}
	}
	b.log.InfoContext(ctx, "fixtures checked", "inserted", inserted)
	return nil
}

// putIfAbsent writes item unless an item with the same key exists. It reports whether it wrote.
func (b *bootstrapper) putIfAbsent(ctx context.Context, table, key string, item map[string]ddbtypes.AttributeValue) (bool, error) {
	_, err := b.dynamo.PutItem(ctx, &dynamodb.PutItemInput{
		TableName:                aws.String(table),
		Item:                     item,
		ConditionExpression:      aws.String("attribute_not_exists(#k)"),
		ExpressionAttributeNames: map[string]string{"#k": key},
	})
	var cf *ddbtypes.ConditionalCheckFailedException
	if errors.As(err, &cf) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("insert fixture into %s: %w", table, err)
	}
	return true, nil
}

func (b *bootstrapper) uploadIfMissing(ctx context.Context, imageDir string, u upload) error {
	bucket := b.bucketFor(u.kind)
	_, err := b.s3.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(u.key)})
	if err == nil {
		return nil
	}
	if !isNotFound(err) {
		return fmt.Errorf("check fixture picture in %s: %w", bucket, err)
	}
	data, err := os.ReadFile(filepath.Clean(filepath.Join(imageDir, u.file)))
	if err != nil {
		return fmt.Errorf("read fixture picture %s: %w", u.file, err)
	}
	_, err = b.s3.PutObject(ctx, &s3.PutObjectInput{
		Bucket:        aws.String(bucket),
		Key:           aws.String(u.key),
		Body:          bytes.NewReader(data),
		ContentLength: aws.Int64(int64(len(data))),
		ContentType:   aws.String(contentTypeFor(u.file)),
	})
	if err != nil {
		return fmt.Errorf("upload fixture picture to %s: %w", bucket, err)
	}
	return nil
}

func contentTypeFor(file string) string {
	switch strings.ToLower(filepath.Ext(file)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	default:
		return "application/octet-stream"
	}
}
