package localdev

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	sqstypes "github.com/aws/aws-sdk-go-v2/service/sqs/types"
)

// queueClient is the part of *sqs.Client the consumer uses.
type queueClient interface {
	ReceiveMessage(ctx context.Context, in *sqs.ReceiveMessageInput, optFns ...func(*sqs.Options)) (*sqs.ReceiveMessageOutput, error)
	DeleteMessageBatch(ctx context.Context, in *sqs.DeleteMessageBatchInput, optFns ...func(*sqs.Options)) (*sqs.DeleteMessageBatchOutput, error)
}

// batchHandler is handler.API.SendDropOffEmails: the production queue worker.
type batchHandler func(context.Context, events.SQSEvent) (events.SQSEventResponse, error)

// queueConsumer long-polls the drop-off queue like the Lambda event source mapping: batches of
// up to ten, partial batch failures. Only successful records are deleted; failed ones become
// visible again after the queue's visibility timeout, and ElasticMQ moves a record to the
// dead-letter queue after five receives.
type queueConsumer struct {
	sqs      queueClient
	queueURL string
	queueARN string
	handle   batchHandler
	log      *slog.Logger
	// wait is how long one receive call long-polls (0 in tests).
	wait int32
	// sleep waits between failed polls; injectable for tests.
	sleep func(context.Context, time.Duration) error
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// run polls until ctx ends. Errors are logged and retried with a growing pause.
func (c *queueConsumer) run(ctx context.Context) {
	backoff := time.Second
	for ctx.Err() == nil {
		if _, err := c.poll(ctx); err != nil {
			if ctx.Err() != nil {
				return
			}
			c.log.ErrorContext(ctx, "drop-off queue poll failed", "err", err)
			if c.sleep(ctx, backoff) != nil {
				return
			}
			backoff = min(backoff*2, 30*time.Second)
			continue
		}
		backoff = time.Second
	}
}

// poll receives one batch, runs the worker and deletes the records that succeeded. It returns
// how many records it deleted.
func (c *queueConsumer) poll(ctx context.Context) (int, error) {
	out, err := c.sqs.ReceiveMessage(ctx, &sqs.ReceiveMessageInput{
		QueueUrl:                    aws.String(c.queueURL),
		MaxNumberOfMessages:         10,
		WaitTimeSeconds:             c.wait,
		MessageSystemAttributeNames: []sqstypes.MessageSystemAttributeName{sqstypes.MessageSystemAttributeNameAll},
	})
	if err != nil {
		return 0, fmt.Errorf("receive drop-off jobs: %w", err)
	}
	if len(out.Messages) == 0 {
		return 0, nil
	}
	ev := events.SQSEvent{Records: make([]events.SQSMessage, 0, len(out.Messages))}
	for _, m := range out.Messages {
		ev.Records = append(ev.Records, events.SQSMessage{
			MessageId:      aws.ToString(m.MessageId),
			ReceiptHandle:  aws.ToString(m.ReceiptHandle),
			Body:           aws.ToString(m.Body),
			Md5OfBody:      aws.ToString(m.MD5OfBody),
			Attributes:     m.Attributes,
			EventSource:    "aws:sqs",
			EventSourceARN: c.queueARN,
			AWSRegion:      Region,
		})
	}
	res, err := c.handle(ctx, ev)
	if err != nil {
		// A function error fails the whole batch, as with Lambda: nothing is deleted.
		return 0, fmt.Errorf("drop-off worker: %w", err)
	}
	failed := map[string]bool{}
	for _, f := range res.BatchItemFailures {
		failed[f.ItemIdentifier] = true
	}
	var entries []sqstypes.DeleteMessageBatchRequestEntry
	for i, m := range out.Messages {
		if failed[aws.ToString(m.MessageId)] {
			continue
		}
		entries = append(entries, sqstypes.DeleteMessageBatchRequestEntry{
			Id:            aws.String(strconv.Itoa(i)),
			ReceiptHandle: m.ReceiptHandle,
		})
	}
	if len(entries) == 0 {
		return 0, nil
	}
	del, err := c.sqs.DeleteMessageBatch(ctx, &sqs.DeleteMessageBatchInput{
		QueueUrl: aws.String(c.queueURL),
		Entries:  entries,
	})
	if err != nil {
		return 0, fmt.Errorf("delete finished drop-off jobs: %w", err)
	}
	if len(del.Failed) > 0 {
		return len(entries) - len(del.Failed), errors.New("some finished drop-off jobs were not deleted and will run again")
	}
	return len(entries), nil
}
