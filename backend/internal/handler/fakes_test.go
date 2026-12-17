package handler_test

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"

	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/aws-sdk-go-v2/service/sesv2"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	sqstypes "github.com/aws/aws-sdk-go-v2/service/sqs/types"
)

// fakeDynamo is an in-memory DynamoDB good enough for the expressions the store builds:
// "SET #a = :a, ..." updates and conditions made of attribute_exists / attribute_not_exists
// and equality checks. Overrides let a test inject errors or canned query pages.
type fakeDynamo struct {
	mu     sync.Mutex
	tables map[string]map[string]map[string]types.AttributeValue // table -> key -> item

	updateErr error // returned by UpdateItem instead of applying it
	getErr    error // returned by GetItem
	queryFn   func(*dynamodb.QueryInput) (*dynamodb.QueryOutput, error)
	queries   []*dynamodb.QueryInput
}

var tableKeys = map[string]string{"Wishes": "wishId", "NGOs": "ngoId", "Donors": "donorId"}

func newFakeDynamo() *fakeDynamo {
	return &fakeDynamo{tables: map[string]map[string]map[string]types.AttributeValue{
		"Wishes": {}, "NGOs": {}, "Donors": {},
	}}
}

// put stores any struct or map as an item.
func (f *fakeDynamo) put(table string, v any) {
	item, err := attributevalue.MarshalMap(v)
	if err != nil {
		panic(err)
	}
	key := item[tableKeys[table]].(*types.AttributeValueMemberS).Value
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tables[table][key] = item
}

func (f *fakeDynamo) item(table, key string) map[string]types.AttributeValue {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.tables[table][key]
}

func keyOf(table string, key map[string]types.AttributeValue) string {
	return key[tableKeys[table]].(*types.AttributeValueMemberS).Value
}

func (f *fakeDynamo) GetItem(_ context.Context, in *dynamodb.GetItemInput, _ ...func(*dynamodb.Options)) (*dynamodb.GetItemOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.getErr != nil {
		return nil, f.getErr
	}
	return &dynamodb.GetItemOutput{Item: f.tables[*in.TableName][keyOf(*in.TableName, in.Key)]}, nil
}

var (
	reAssign    = regexp.MustCompile(`(#\d+) = (:\d+)`)
	reExists    = regexp.MustCompile(`attribute_exists \((#?\w+)\)`)
	reNotExists = regexp.MustCompile(`attribute_not_exists\s*\(\s*(#?\w+)\s*\)`)
	// The expression builder writes "if_not_exists (#2, :2)".
	reIfNotExists = regexp.MustCompile(`(#\d+) = if_not_exists\s*\((#\d+), (:\d+)\)`)
)

func resolveName(n string, names map[string]string) string {
	if strings.HasPrefix(n, "#") {
		return names[n]
	}
	return n
}

func checkCondition(cond string, item map[string]types.AttributeValue, names map[string]string, values map[string]types.AttributeValue) bool {
	for _, m := range reExists.FindAllStringSubmatch(cond, -1) {
		if _, ok := item[resolveName(m[1], names)]; !ok {
			return false
		}
	}
	for _, m := range reNotExists.FindAllStringSubmatch(cond, -1) {
		if _, ok := item[resolveName(m[1], names)]; ok {
			return false
		}
	}
	for _, m := range reAssign.FindAllStringSubmatch(cond, -1) {
		if !reflect.DeepEqual(item[names[m[1]]], values[m[2]]) {
			return false
		}
	}
	return true
}

func (f *fakeDynamo) PutItem(_ context.Context, in *dynamodb.PutItemInput, _ ...func(*dynamodb.Options)) (*dynamodb.PutItemOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	table := *in.TableName
	key := keyOf(table, in.Item)
	if in.ConditionExpression != nil && !checkCondition(*in.ConditionExpression, f.tables[table][key], in.ExpressionAttributeNames, in.ExpressionAttributeValues) {
		return nil, &types.ConditionalCheckFailedException{Message: strPtr("condition failed")}
	}
	f.tables[table][key] = in.Item
	return &dynamodb.PutItemOutput{}, nil
}

func (f *fakeDynamo) UpdateItem(_ context.Context, in *dynamodb.UpdateItemInput, _ ...func(*dynamodb.Options)) (*dynamodb.UpdateItemOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.updateErr != nil {
		return nil, f.updateErr
	}
	table := *in.TableName
	key := keyOf(table, in.Key)
	current := f.tables[table][key]
	if current == nil {
		current = map[string]types.AttributeValue{}
	}
	exists := len(current) > 0
	if in.ConditionExpression != nil && !checkCondition(*in.ConditionExpression, current, in.ExpressionAttributeNames, in.ExpressionAttributeValues) {
		return nil, &types.ConditionalCheckFailedException{Message: strPtr("condition failed")}
	}
	// The builder writes one clause per line: "REMOVE #a, #b" and "SET #c = :c, ...".
	var setExpr string
	next := make(map[string]types.AttributeValue, len(current))
	for k, v := range current {
		next[k] = v
	}
	for _, clause := range strings.Split(*in.UpdateExpression, "\n") {
		if names, ok := strings.CutPrefix(strings.TrimSpace(clause), "REMOVE "); ok {
			for _, name := range strings.Split(names, ",") {
				delete(next, in.ExpressionAttributeNames[strings.TrimSpace(name)])
			}
			continue
		}
		setExpr += clause + "\n"
	}
	for _, m := range reAssign.FindAllStringSubmatch(setExpr, -1) {
		next[in.ExpressionAttributeNames[m[1]]] = in.ExpressionAttributeValues[m[2]]
	}
	// "#n = if_not_exists(#n, :v)" only sets a missing attribute.
	for _, m := range reIfNotExists.FindAllStringSubmatch(*in.UpdateExpression, -1) {
		if _, ok := next[in.ExpressionAttributeNames[m[1]]]; !ok {
			next[in.ExpressionAttributeNames[m[1]]] = in.ExpressionAttributeValues[m[3]]
		}
	}
	if !exists { // an update creates the item, key included
		for k, v := range in.Key {
			next[k] = v
		}
	}
	f.tables[table][key] = next
	return &dynamodb.UpdateItemOutput{Attributes: next}, nil
}

func (f *fakeDynamo) Query(_ context.Context, in *dynamodb.QueryInput, _ ...func(*dynamodb.Options)) (*dynamodb.QueryOutput, error) {
	f.mu.Lock()
	f.queries = append(f.queries, in)
	f.mu.Unlock()
	if f.queryFn == nil {
		return nil, errors.New("fake: no query configured")
	}
	return f.queryFn(in)
}

// fakeSES records emails and can fail.
type fakeSES struct {
	mu   sync.Mutex
	sent []*sesv2.SendEmailInput
	err  error
}

func (f *fakeSES) SendEmail(_ context.Context, in *sesv2.SendEmailInput, _ ...func(*sesv2.Options)) (*sesv2.SendEmailOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return nil, f.err
	}
	f.sent = append(f.sent, in)
	return &sesv2.SendEmailOutput{}, nil
}

func (f *fakeSES) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.sent)
}

func (f *fakeSES) lastText() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.sent) == 0 {
		return ""
	}
	return *f.sent[len(f.sent)-1].Content.Simple.Body.Text.Data
}

// fakeS3 is the redacted bucket: HeadObject and deletes.
type fakeS3 struct {
	keys      map[string]bool
	mu        sync.Mutex
	deleted   []string
	deleteErr error
}

func (f *fakeS3) DeleteObject(_ context.Context, in *s3.DeleteObjectInput, _ ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.deleteErr != nil {
		return nil, f.deleteErr
	}
	f.deleted = append(f.deleted, *in.Key)
	return &s3.DeleteObjectOutput{}, nil
}

func (f *fakeS3) HeadObject(_ context.Context, in *s3.HeadObjectInput, _ ...func(*s3.Options)) (*s3.HeadObjectOutput, error) {
	if f.keys[*in.Key] {
		return &s3.HeadObjectOutput{}, nil
	}
	return nil, &s3types.NotFound{}
}

// fakeSQS is the drop-off queue: it records message bodies, and can fail a whole call
// (err) or report every entry as failed (rejectAll).
type fakeSQS struct {
	mu        sync.Mutex
	bodies    []string
	err       error
	rejectAll bool
}

func (f *fakeSQS) SendMessageBatch(_ context.Context, in *sqs.SendMessageBatchInput, _ ...func(*sqs.Options)) (*sqs.SendMessageBatchOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return nil, f.err
	}
	if len(in.Entries) > 10 {
		return nil, errors.New("fake: more than 10 entries in one batch")
	}
	out := &sqs.SendMessageBatchOutput{}
	for _, e := range in.Entries {
		if f.rejectAll {
			out.Failed = append(out.Failed, sqstypes.BatchResultErrorEntry{Id: e.Id, Code: strPtr("InternalError")})
			continue
		}
		f.bodies = append(f.bodies, *e.MessageBody)
		out.Successful = append(out.Successful, sqstypes.SendMessageBatchResultEntry{Id: e.Id})
	}
	return out, nil
}

func (f *fakeSQS) queued() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.bodies)
}

// fakePresigner signs nothing; it records each form's key and conditions.
type fakePresigner struct {
	keys       []string
	conditions [][]any
}

func (f *fakePresigner) PresignPostObject(_ context.Context, in *s3.PutObjectInput, optFns ...func(*s3.PresignPostOptions)) (*s3.PresignedPostRequest, error) {
	var o s3.PresignPostOptions
	for _, fn := range optFns {
		fn(&o)
	}
	f.keys = append(f.keys, *in.Key)
	f.conditions = append(f.conditions, o.Conditions)
	return &s3.PresignedPostRequest{
		URL:    fmt.Sprintf("https://%s.s3.example.com", *in.Bucket),
		Values: map[string]string{"key": *in.Key, "policy": "p", "X-Amz-Signature": "sig"},
	}, nil
}

// fakeLetters is the private bucket: presigned GETs and deletes.
type fakeLetters struct {
	mu        sync.Mutex
	deleted   []string
	deleteErr error
}

func (f *fakeLetters) DeleteObject(_ context.Context, in *s3.DeleteObjectInput, _ ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.deleteErr != nil {
		return nil, f.deleteErr
	}
	f.deleted = append(f.deleted, *in.Key)
	return &s3.DeleteObjectOutput{}, nil
}

func (f *fakeLetters) PresignGetObject(_ context.Context, in *s3.GetObjectInput, _ ...func(*s3.PresignOptions)) (*v4.PresignedHTTPRequest, error) {
	return &v4.PresignedHTTPRequest{
		URL:    fmt.Sprintf("https://%s.s3.example.com/%s?X-Amz-Signature=sig", *in.Bucket, url.PathEscape(*in.Key)),
		Method: "GET",
	}, nil
}

func strPtr(s string) *string { return &s }
