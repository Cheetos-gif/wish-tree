// Package store implements wish.Store on DynamoDB and wish.Objects on S3.
package store

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/expression"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	sqstypes "github.com/aws/aws-sdk-go-v2/service/sqs/types"

	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// Wishes GSIs.
const (
	// StatusCityIndex is the public board: partition "status", sort "city".
	StatusCityIndex = "status-city-index"
	// NGOStatusIndex is an NGO's own wishes: partition "ngoId", sort "status".
	NGOStatusIndex = "ngoId-status-index"
	// DonorClaimedIndex is a donor's claimed wishes: partition "donorId", sort "claimedAt".
	// Sparse: only claimed wishes have a donorId.
	DonorClaimedIndex = "donorId-claimedAt-index"
)

// maxQueryPages bounds how many DynamoDB pages one list request reads to fill a page
// when a filter drops items.
const maxQueryPages = 5

// DynamoDB is the part of *dynamodb.Client the store uses.
type DynamoDB interface {
	GetItem(ctx context.Context, in *dynamodb.GetItemInput, optFns ...func(*dynamodb.Options)) (*dynamodb.GetItemOutput, error)
	PutItem(ctx context.Context, in *dynamodb.PutItemInput, optFns ...func(*dynamodb.Options)) (*dynamodb.PutItemOutput, error)
	UpdateItem(ctx context.Context, in *dynamodb.UpdateItemInput, optFns ...func(*dynamodb.Options)) (*dynamodb.UpdateItemOutput, error)
	Query(ctx context.Context, in *dynamodb.QueryInput, optFns ...func(*dynamodb.Options)) (*dynamodb.QueryOutput, error)
}

// Tables names the three tables.
type Tables struct {
	Wishes, NGOs, Donors string
}

// Store reads and writes the Wishes, NGOs and Donors tables.
type Store struct {
	db     DynamoDB
	tables Tables
}

// New returns a Store.
func New(db DynamoDB, tables Tables) *Store {
	return &Store{db: db, tables: tables}
}

func (s *Store) get(ctx context.Context, table, keyName, key string, out any) error {
	res, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(table),
		Key:       map[string]types.AttributeValue{keyName: &types.AttributeValueMemberS{Value: key}},
	})
	if err != nil {
		return fmt.Errorf("get %s %s: %w", table, key, err)
	}
	if res.Item == nil {
		return fmt.Errorf("get %s %s: %w", table, key, wish.ErrNotFound)
	}
	if err := attributevalue.UnmarshalMap(res.Item, out); err != nil {
		return fmt.Errorf("decode %s %s: %w", table, key, err)
	}
	return nil
}

// GetWish loads one wish.
func (s *Store) GetWish(ctx context.Context, wishID string) (*wish.Wish, error) {
	var w wish.Wish
	if err := s.get(ctx, s.tables.Wishes, "wishId", wishID, &w); err != nil {
		return nil, err
	}
	return &w, nil
}

// GetNGO loads one NGO.
func (s *Store) GetNGO(ctx context.Context, ngoID string) (*wish.NGO, error) {
	var n wish.NGO
	if err := s.get(ctx, s.tables.NGOs, "ngoId", ngoID, &n); err != nil {
		return nil, err
	}
	return &n, nil
}

// GetDonor loads one donor.
func (s *Store) GetDonor(ctx context.Context, donorID string) (*wish.Donor, error) {
	var d wish.Donor
	if err := s.get(ctx, s.tables.Donors, "donorId", donorID, &d); err != nil {
		return nil, err
	}
	return &d, nil
}

// CreateDonor writes a new donor; wish.ErrConflict if it already exists.
func (s *Store) CreateDonor(ctx context.Context, d wish.Donor) error {
	item, err := attributevalue.MarshalMap(d)
	if err != nil {
		return fmt.Errorf("encode donor: %w", err)
	}
	_, err = s.db.PutItem(ctx, &dynamodb.PutItemInput{
		TableName:           aws.String(s.tables.Donors),
		Item:                item,
		ConditionExpression: aws.String("attribute_not_exists(donorId)"),
	})
	if err != nil {
		return fmt.Errorf("create donor %s: %w", d.DonorID, mapConditionErr(err))
	}
	return nil
}

// UpdateWish applies a conditional update and returns the new item. A failed condition
// (wrong status, wrong owner, missing item, or a lost race) is wish.ErrConflict.
func (s *Store) UpdateWish(ctx context.Context, u wish.Update) (*wish.Wish, error) {
	update := expression.Set(expression.Name("updatedAt"), expression.Value(u.UpdatedAt))
	if u.To != "" {
		update = update.Set(expression.Name("status"), expression.Value(u.To))
	}
	for name, value := range u.Set {
		update = update.Set(expression.Name(name), expression.Value(value))
	}
	for _, name := range u.Remove {
		update = update.Remove(expression.Name(name))
	}
	cond := expression.AttributeExists(expression.Name("wishId")).
		And(expression.Name("status").Equal(expression.Value(u.From)))
	if u.OwnerNGOID != "" {
		cond = cond.And(expression.Name("ngoId").Equal(expression.Value(u.OwnerNGOID)))
	}
	expr, err := expression.NewBuilder().WithUpdate(update).WithCondition(cond).Build()
	if err != nil {
		return nil, fmt.Errorf("build update for %s: %w", u.WishID, err)
	}
	res, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName:                 aws.String(s.tables.Wishes),
		Key:                       map[string]types.AttributeValue{"wishId": &types.AttributeValueMemberS{Value: u.WishID}},
		UpdateExpression:          expr.Update(),
		ConditionExpression:       expr.Condition(),
		ExpressionAttributeNames:  expr.Names(),
		ExpressionAttributeValues: expr.Values(),
		ReturnValues:              types.ReturnValueAllNew,
	})
	if err != nil {
		return nil, fmt.Errorf("update wish %s: %w", u.WishID, mapConditionErr(err))
	}
	var w wish.Wish
	if err := attributevalue.UnmarshalMap(res.Attributes, &w); err != nil {
		return nil, fmt.Errorf("decode wish %s: %w", u.WishID, err)
	}
	return &w, nil
}

func mapConditionErr(err error) error {
	var ccf *types.ConditionalCheckFailedException
	if errors.As(err, &ccf) {
		return fmt.Errorf("%w: %w", wish.ErrConflict, err)
	}
	return err
}

// cursor is a GSI ExclusiveStartKey (the table key plus the index keys, all strings),
// carried opaquely between pages.
type cursor map[string]string

func encodeCursor(c cursor) string {
	b, _ := json.Marshal(c) // a map of strings always marshals
	return base64.RawURLEncoding.EncodeToString(b)
}

// decodeCursor accepts only a cursor with exactly the given non-empty keys.
func decodeCursor(s string, keys []string) (cursor, error) {
	var c cursor
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || json.Unmarshal(b, &c) != nil || len(c) != len(keys) {
		return nil, wish.Invalid("cursor", "invalid cursor")
	}
	for _, k := range keys {
		if c[k] == "" {
			return nil, wish.Invalid("cursor", "invalid cursor")
		}
	}
	return c, nil
}

func (c cursor) key() map[string]types.AttributeValue {
	out := make(map[string]types.AttributeValue, len(c))
	for k, v := range c {
		out[k] = &types.AttributeValueMemberS{Value: v}
	}
	return out
}

// indexQuery is one paged query on a Wishes GSI.
type indexQuery struct {
	index  string
	keys   []string // attributes of the index's LastEvaluatedKey
	expr   expression.Expression
	limit  int
	cursor string
	// matches reports whether a decoded cursor belongs to this query's filters.
	matches func(cursor) bool
	// keyOf builds the resume key for a returned wish.
	keyOf func(wish.Wish) cursor
	// newestFirst reads the index sort key in descending order.
	newestFirst bool
}

// queryIndex reads up to maxQueryPages DynamoDB pages to fill one API page (a filter may
// drop items), returns exactly limit items, and a cursor that resumes after the last one.
func (s *Store) queryIndex(ctx context.Context, q indexQuery) (wish.Page, error) {
	if q.limit < 1 || q.limit > wish.MaxLimit {
		return wish.Page{}, wish.Invalid("limit", fmt.Sprintf("must be between 1 and %d", wish.MaxLimit))
	}
	var start map[string]types.AttributeValue
	if q.cursor != "" {
		c, err := decodeCursor(q.cursor, q.keys)
		if err != nil {
			return wish.Page{}, err
		}
		if !q.matches(c) {
			return wish.Page{}, wish.Invalid("cursor", "cursor does not match these filters")
		}
		start = c.key()
	}

	pageSize := int32(q.limit) // #nosec G115 -- bounded by wish.MaxLimit above
	wishes := make([]wish.Wish, 0, q.limit)
	last := start
	for page := 0; page < maxQueryPages && len(wishes) < q.limit; page++ {
		res, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName:                 aws.String(s.tables.Wishes),
			IndexName:                 aws.String(q.index),
			KeyConditionExpression:    q.expr.KeyCondition(),
			FilterExpression:          q.expr.Filter(),
			ExpressionAttributeNames:  q.expr.Names(),
			ExpressionAttributeValues: q.expr.Values(),
			ExclusiveStartKey:         last,
			Limit:                     aws.Int32(pageSize),
			ScanIndexForward:          aws.Bool(!q.newestFirst),
		})
		if err != nil {
			return wish.Page{}, fmt.Errorf("query %s: %w", q.index, err)
		}
		var items []wish.Wish
		if err := attributevalue.UnmarshalListOfMaps(res.Items, &items); err != nil {
			return wish.Page{}, fmt.Errorf("decode %s: %w", q.index, err)
		}
		wishes = append(wishes, items...)
		last = res.LastEvaluatedKey
		if len(last) == 0 {
			break
		}
	}

	out := wish.Page{Wishes: wishes}
	if len(wishes) > q.limit {
		// Return exactly limit items and resume right after the last one returned.
		out.Wishes = wishes[:q.limit]
		out.NextCursor = encodeCursor(q.keyOf(out.Wishes[q.limit-1]))
		return out, nil
	}
	if len(last) > 0 {
		var c cursor
		if err := attributevalue.UnmarshalMap(last, &c); err != nil {
			return wish.Page{}, fmt.Errorf("decode last key: %w", err)
		}
		out.NextCursor = encodeCursor(c)
	}
	return out, nil
}

// ListWishes queries the status-city GSI. City is a key condition; price is a filter, so
// it may read a few DynamoDB pages to fill one API page.
func (s *Store) ListWishes(ctx context.Context, q wish.ListQuery) (wish.Page, error) {
	keyCond := expression.Key("status").Equal(expression.Value(q.Status))
	if q.City != "" {
		keyCond = keyCond.And(expression.Key("city").Equal(expression.Value(q.City)))
	}
	b := expression.NewBuilder().WithKeyCondition(keyCond)
	var filter *expression.ConditionBuilder
	addFilter := func(c expression.ConditionBuilder) {
		if filter == nil {
			filter = &c
			return
		}
		f := filter.And(c)
		filter = &f
	}
	if q.MinPrice != nil {
		addFilter(expression.Name("giftPrice").GreaterThanEqual(expression.Value(*q.MinPrice)))
	}
	if q.MaxPrice != nil {
		addFilter(expression.Name("giftPrice").LessThanEqual(expression.Value(*q.MaxPrice)))
	}
	if filter != nil {
		b = b.WithFilter(*filter)
	}
	expr, err := b.Build()
	if err != nil {
		return wish.Page{}, fmt.Errorf("build board query: %w", err)
	}
	return s.queryIndex(ctx, indexQuery{
		index:  StatusCityIndex,
		keys:   []string{"wishId", "status", "city"},
		expr:   expr,
		limit:  q.Limit,
		cursor: q.Cursor,
		matches: func(c cursor) bool {
			return c["status"] == string(q.Status) && (q.City == "" || c["city"] == q.City)
		},
		keyOf: func(w wish.Wish) cursor {
			return cursor{"wishId": w.WishID, "status": string(w.Status), "city": w.City}
		},
	})
}

// ListNGOWishes queries the ngoId-status GSI: one NGO's wishes, optionally in one status.
func (s *Store) ListNGOWishes(ctx context.Context, q wish.NGOListQuery) (wish.Page, error) {
	keyCond := expression.Key("ngoId").Equal(expression.Value(q.NGOID))
	if q.Status != "" {
		keyCond = keyCond.And(expression.Key("status").Equal(expression.Value(q.Status)))
	}
	expr, err := expression.NewBuilder().WithKeyCondition(keyCond).Build()
	if err != nil {
		return wish.Page{}, fmt.Errorf("build NGO query: %w", err)
	}
	return s.queryIndex(ctx, indexQuery{
		index:  NGOStatusIndex,
		keys:   []string{"wishId", "ngoId", "status"},
		expr:   expr,
		limit:  q.Limit,
		cursor: q.Cursor,
		matches: func(c cursor) bool {
			return c["ngoId"] == q.NGOID && (q.Status == "" || c["status"] == string(q.Status))
		},
		keyOf: func(w wish.Wish) cursor {
			return cursor{"wishId": w.WishID, "ngoId": w.NGOID, "status": string(w.Status)}
		},
	})
}

// ListDonorWishes queries the donorId-claimedAt GSI: one donor's claims, newest first.
func (s *Store) ListDonorWishes(ctx context.Context, q wish.DonorListQuery) (wish.Page, error) {
	expr, err := expression.NewBuilder().
		WithKeyCondition(expression.Key("donorId").Equal(expression.Value(q.DonorID))).Build()
	if err != nil {
		return wish.Page{}, fmt.Errorf("build donor query: %w", err)
	}
	return s.queryIndex(ctx, indexQuery{
		index:       DonorClaimedIndex,
		keys:        []string{"wishId", "donorId", "claimedAt"},
		expr:        expr,
		limit:       q.Limit,
		cursor:      q.Cursor,
		newestFirst: true,
		matches:     func(c cursor) bool { return c["donorId"] == q.DonorID },
		keyOf: func(w wish.Wish) cursor {
			c := cursor{"wishId": w.WishID, "donorId": q.DonorID}
			if w.ClaimedAt != nil {
				c["claimedAt"] = *w.ClaimedAt
			}
			return c
		},
	})
}

// SaveNGOProfile sets an NGO's name, city and drop-off address, creating the item if
// needed. Other attributes (contact email, createdAt) are kept.
func (s *Store) SaveNGOProfile(ctx context.Context, n wish.NGO) (*wish.NGO, error) {
	update := expression.Set(expression.Name("name"), expression.Value(n.Name)).
		Set(expression.Name("city"), expression.Value(n.City)).
		Set(expression.Name("address"), expression.Value(n.Address)).
		Set(expression.Name("updatedAt"), expression.Value(n.UpdatedAt)).
		Set(expression.Name("createdAt"), expression.IfNotExists(expression.Name("createdAt"), expression.Value(n.UpdatedAt)))
	expr, err := expression.NewBuilder().WithUpdate(update).Build()
	if err != nil {
		return nil, fmt.Errorf("build NGO update: %w", err)
	}
	res, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName:                 aws.String(s.tables.NGOs),
		Key:                       map[string]types.AttributeValue{"ngoId": &types.AttributeValueMemberS{Value: n.NGOID}},
		UpdateExpression:          expr.Update(),
		ExpressionAttributeNames:  expr.Names(),
		ExpressionAttributeValues: expr.Values(),
		ReturnValues:              types.ReturnValueAllNew,
	})
	if err != nil {
		return nil, fmt.Errorf("save NGO %s: %w", n.NGOID, err)
	}
	var out wish.NGO
	if err := attributevalue.UnmarshalMap(res.Attributes, &out); err != nil {
		return nil, fmt.Errorf("decode NGO %s: %w", n.NGOID, err)
	}
	return &out, nil
}

// S3 is the part of *s3.Client used on the redacted bucket.
type S3 interface {
	HeadObject(ctx context.Context, in *s3.HeadObjectInput, optFns ...func(*s3.Options)) (*s3.HeadObjectOutput, error)
	DeleteObject(ctx context.Context, in *s3.DeleteObjectInput, optFns ...func(*s3.Options)) (*s3.DeleteObjectOutput, error)
}

// Objects implements wish.Objects for one bucket.
type Objects struct {
	s3     S3
	bucket string
}

// NewObjects returns Objects for bucket.
func NewObjects(client S3, bucket string) *Objects {
	return &Objects{s3: client, bucket: bucket}
}

// Exists reports whether key is in the bucket.
func (o *Objects) Exists(ctx context.Context, key string) (bool, error) {
	_, err := o.s3.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(o.bucket), Key: aws.String(key)})
	if err == nil {
		return true, nil
	}
	var nf *s3types.NotFound
	if errors.As(err, &nf) {
		return false, nil
	}
	return false, fmt.Errorf("head %s: %w", key, err)
}

// Delete removes key. S3 reports success for a missing key too.
func (o *Objects) Delete(ctx context.Context, key string) error {
	if _, err := o.s3.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(o.bucket), Key: aws.String(key)}); err != nil {
		return fmt.Errorf("delete %s: %w", key, err)
	}
	return nil
}

// LettersS3 is the part of *s3.Client used on the private letters bucket.
type LettersS3 interface {
	DeleteObject(ctx context.Context, in *s3.DeleteObjectInput, optFns ...func(*s3.Options)) (*s3.DeleteObjectOutput, error)
}

// GetPresigner signs S3 GET URLs (implemented by *s3.PresignClient).
type GetPresigner interface {
	PresignGetObject(ctx context.Context, in *s3.GetObjectInput, optFns ...func(*s3.PresignOptions)) (*v4.PresignedHTTPRequest, error)
}

// LetterURLTTL is how long a presigned URL of an original letter stays valid.
const LetterURLTTL = 5 * time.Minute

// Letters implements wish.Letters on the private bucket.
type Letters struct {
	s3      LettersS3
	presign GetPresigner
	bucket  string
}

// NewLetters returns Letters for bucket.
func NewLetters(client LettersS3, presign GetPresigner, bucket string) *Letters {
	return &Letters{s3: client, presign: presign, bucket: bucket}
}

// URL returns a presigned GET URL for key, valid for LetterURLTTL.
func (l *Letters) URL(ctx context.Context, key string) (string, error) {
	req, err := l.presign.PresignGetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(l.bucket), Key: aws.String(key)},
		s3.WithPresignExpires(LetterURLTTL))
	if err != nil {
		return "", fmt.Errorf("presign letter: %w", err)
	}
	return req.URL, nil
}

// Delete removes key. S3 reports success for a missing key too.
func (l *Letters) Delete(ctx context.Context, key string) error {
	if _, err := l.s3.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(l.bucket), Key: aws.String(key)}); err != nil {
		return fmt.Errorf("delete letter: %w", err)
	}
	return nil
}

// SQS is the part of *sqs.Client used to queue drop-off emails.
type SQS interface {
	SendMessageBatch(ctx context.Context, in *sqs.SendMessageBatchInput, optFns ...func(*sqs.Options)) (*sqs.SendMessageBatchOutput, error)
}

// sqsBatchMax is the most entries one SendMessageBatch takes.
const sqsBatchMax = 10

// DropOffQueue implements wish.DropOffQueue on one SQS queue.
type DropOffQueue struct {
	sqs SQS
	url string
}

// NewDropOffQueue returns a DropOffQueue for the queue at queueURL.
func NewDropOffQueue(client SQS, queueURL string) *DropOffQueue {
	return &DropOffQueue{sqs: client, url: queueURL}
}

// Enqueue sends jobs in batches of ten, one JSON message per job, and returns how many
// were queued. It stops at the first batch that fails in whole or in part.
func (q *DropOffQueue) Enqueue(ctx context.Context, jobs []wish.DropOffJob) (int, error) {
	queued := 0
	for start := 0; start < len(jobs); start += sqsBatchMax {
		batch := jobs[start:min(start+sqsBatchMax, len(jobs))]
		entries := make([]sqstypes.SendMessageBatchRequestEntry, len(batch))
		for i, job := range batch {
			body, _ := json.Marshal(job) // two strings always marshal
			entries[i] = sqstypes.SendMessageBatchRequestEntry{Id: aws.String(strconv.Itoa(i)), MessageBody: aws.String(string(body))}
		}
		res, err := q.sqs.SendMessageBatch(ctx, &sqs.SendMessageBatchInput{QueueUrl: aws.String(q.url), Entries: entries})
		if err != nil {
			return queued, fmt.Errorf("queue drop-off emails: %w", err)
		}
		queued += len(res.Successful)
		if len(res.Failed) > 0 {
			return queued, fmt.Errorf("queue drop-off emails: %d of %d failed (%s)",
				len(res.Failed), len(entries), aws.ToString(res.Failed[0].Code))
		}
	}
	return queued, nil
}
