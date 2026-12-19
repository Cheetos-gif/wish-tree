package store

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/sqs"

	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// PushNGOIndex finds NGO staff subscriptions: partition "ngoId" (set only for NGO staff).
const PushNGOIndex = "ngoId-index"

// PushDynamoDB is the part of *dynamodb.Client used on the push subscriptions table.
type PushDynamoDB interface {
	PutItem(ctx context.Context, in *dynamodb.PutItemInput, optFns ...func(*dynamodb.Options)) (*dynamodb.PutItemOutput, error)
	DeleteItem(ctx context.Context, in *dynamodb.DeleteItemInput, optFns ...func(*dynamodb.Options)) (*dynamodb.DeleteItemOutput, error)
	Query(ctx context.Context, in *dynamodb.QueryInput, optFns ...func(*dynamodb.Options)) (*dynamodb.QueryOutput, error)
}

// PushSubscriptions implements wish.PushStore on one table: partition userId, sort
// subscriptionId.
type PushSubscriptions struct {
	db    PushDynamoDB
	table string
}

// NewPushSubscriptions returns PushSubscriptions for table.
func NewPushSubscriptions(db PushDynamoDB, table string) *PushSubscriptions {
	return &PushSubscriptions{db: db, table: table}
}

// PutPushSubscription creates or replaces one subscription.
func (p *PushSubscriptions) PutPushSubscription(ctx context.Context, sub wish.PushSubscription) error {
	item, err := attributevalue.MarshalMap(sub)
	if err != nil {
		return fmt.Errorf("encode push subscription: %w", err)
	}
	if _, err := p.db.PutItem(ctx, &dynamodb.PutItemInput{TableName: aws.String(p.table), Item: item}); err != nil {
		return fmt.Errorf("put push subscription: %w", err)
	}
	return nil
}

// DeletePushSubscription removes one subscription. A missing one is not an error.
func (p *PushSubscriptions) DeletePushSubscription(ctx context.Context, userID, subscriptionID string) error {
	_, err := p.db.DeleteItem(ctx, &dynamodb.DeleteItemInput{
		TableName: aws.String(p.table),
		Key: map[string]types.AttributeValue{
			"userId":         &types.AttributeValueMemberS{Value: userID},
			"subscriptionId": &types.AttributeValueMemberS{Value: subscriptionID},
		},
	})
	if err != nil {
		return fmt.Errorf("delete push subscription: %w", err)
	}
	return nil
}

// ListPushSubscriptions returns every subscription of one user.
func (p *PushSubscriptions) ListPushSubscriptions(ctx context.Context, userID string) ([]wish.PushSubscription, error) {
	return p.query(ctx, "", "userId", userID)
}

// ListNGOPushSubscriptions returns every subscription of one NGO's staff.
func (p *PushSubscriptions) ListNGOPushSubscriptions(ctx context.Context, ngoID string) ([]wish.PushSubscription, error) {
	return p.query(ctx, PushNGOIndex, "ngoId", ngoID)
}

// query reads every page where key = value, on the table or an index.
func (p *PushSubscriptions) query(ctx context.Context, index, key, value string) ([]wish.PushSubscription, error) {
	in := &dynamodb.QueryInput{
		TableName:                 aws.String(p.table),
		KeyConditionExpression:    aws.String("#k = :v"),
		ExpressionAttributeNames:  map[string]string{"#k": key},
		ExpressionAttributeValues: map[string]types.AttributeValue{":v": &types.AttributeValueMemberS{Value: value}},
	}
	if index != "" {
		in.IndexName = aws.String(index)
	}
	var out []wish.PushSubscription
	for {
		res, err := p.db.Query(ctx, in)
		if err != nil {
			return nil, fmt.Errorf("query push subscriptions by %s: %w", key, err)
		}
		var page []wish.PushSubscription
		if err := attributevalue.UnmarshalListOfMaps(res.Items, &page); err != nil {
			return nil, fmt.Errorf("decode push subscriptions: %w", err)
		}
		out = append(out, page...)
		if len(res.LastEvaluatedKey) == 0 {
			return out, nil
		}
		in.ExclusiveStartKey = res.LastEvaluatedKey
	}
}

// PushSQS is the part of *sqs.Client used to queue push events.
type PushSQS interface {
	SendMessage(ctx context.Context, in *sqs.SendMessageInput, optFns ...func(*sqs.Options)) (*sqs.SendMessageOutput, error)
}

// PushQueue implements wish.PushQueue on one SQS queue: one JSON message per event.
type PushQueue struct {
	sqs PushSQS
	url string
}

// NewPushQueue returns a PushQueue for the queue at queueURL.
func NewPushQueue(client PushSQS, queueURL string) *PushQueue {
	return &PushQueue{sqs: client, url: queueURL}
}

// Enqueue sends one event.
func (q *PushQueue) Enqueue(ctx context.Context, ev wish.PushEvent) error {
	body, _ := json.Marshal(ev) // strings always marshal
	if _, err := q.sqs.SendMessage(ctx, &sqs.SendMessageInput{QueueUrl: aws.String(q.url), MessageBody: aws.String(string(body))}); err != nil {
		return fmt.Errorf("queue push event: %w", err)
	}
	return nil
}
