// Package store implements wish.Store on DynamoDB and wish.Objects on S3.
package store

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/expression"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"

	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// StatusCityIndex is the Wishes GSI: partition "status", sort "city".
const StatusCityIndex = "status-city-index"

// maxQueryPages bounds how many DynamoDB pages one board request reads to fill a page
// when a price filter drops items.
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

// cursor is the GSI ExclusiveStartKey, carried opaquely between pages.
type cursor struct {
	WishID string `json:"wishId" dynamodbav:"wishId"`
	Status string `json:"status" dynamodbav:"status"`
	City   string `json:"city" dynamodbav:"city"`
}

func encodeCursor(c cursor) string {
	b, _ := json.Marshal(c) // a struct of strings always marshals
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeCursor(s string) (cursor, error) {
	var c cursor
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || json.Unmarshal(b, &c) != nil || c.WishID == "" || c.Status == "" || c.City == "" {
		return cursor{}, wish.Invalid("cursor", "invalid cursor")
	}
	return c, nil
}

func (c cursor) key() map[string]types.AttributeValue {
	return map[string]types.AttributeValue{
		"wishId": &types.AttributeValueMemberS{Value: c.WishID},
		"status": &types.AttributeValueMemberS{Value: c.Status},
		"city":   &types.AttributeValueMemberS{Value: c.City},
	}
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

	var start map[string]types.AttributeValue
	if q.Cursor != "" {
		c, err := decodeCursor(q.Cursor)
		if err != nil {
			return wish.Page{}, err
		}
		if c.Status != string(q.Status) || (q.City != "" && c.City != q.City) {
			return wish.Page{}, wish.Invalid("cursor", "cursor does not match these filters")
		}
		start = c.key()
	}

	if q.Limit < 1 || q.Limit > wish.MaxLimit {
		return wish.Page{}, wish.Invalid("limit", fmt.Sprintf("must be between 1 and %d", wish.MaxLimit))
	}
	pageSize := int32(q.Limit) // #nosec G115 -- bounded by wish.MaxLimit above
	wishes := make([]wish.Wish, 0, q.Limit)
	last := start
	for page := 0; page < maxQueryPages && len(wishes) < q.Limit; page++ {
		res, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName:                 aws.String(s.tables.Wishes),
			IndexName:                 aws.String(StatusCityIndex),
			KeyConditionExpression:    expr.KeyCondition(),
			FilterExpression:          expr.Filter(),
			ExpressionAttributeNames:  expr.Names(),
			ExpressionAttributeValues: expr.Values(),
			ExclusiveStartKey:         last,
			Limit:                     aws.Int32(pageSize),
		})
		if err != nil {
			return wish.Page{}, fmt.Errorf("query board: %w", err)
		}
		var items []wish.Wish
		if err := attributevalue.UnmarshalListOfMaps(res.Items, &items); err != nil {
			return wish.Page{}, fmt.Errorf("decode board: %w", err)
		}
		wishes = append(wishes, items...)
		last = res.LastEvaluatedKey
		if len(last) == 0 {
			break
		}
	}

	out := wish.Page{Wishes: wishes}
	if len(wishes) > q.Limit {
		// Return exactly Limit items and resume right after the last one returned.
		out.Wishes = wishes[:q.Limit]
		lw := out.Wishes[q.Limit-1]
		out.NextCursor = encodeCursor(cursor{WishID: lw.WishID, Status: string(lw.Status), City: lw.City})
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

// S3 is the part of *s3.Client used to check the redacted bucket.
type S3 interface {
	HeadObject(ctx context.Context, in *s3.HeadObjectInput, optFns ...func(*s3.Options)) (*s3.HeadObjectOutput, error)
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
