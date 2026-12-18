package localdev

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"testing"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	sqstypes "github.com/aws/aws-sdk-go-v2/service/sqs/types"
)

// TestQueueIntegration runs the consumer against the real ElasticMQ of a running local stack:
//
//	docker compose exec -T --env LOCAL_INTEGRATION_TEST=1 api \
//	  go -C /workspace/backend test ./internal/localdev -run '^TestQueueIntegration$' -count=1
//
// It makes its own queue and dead-letter queue (one-second visibility, five receives) and
// deletes only those two queues afterwards.
func TestQueueIntegration(t *testing.T) {
	if os.Getenv("LOCAL_INTEGRATION_TEST") != "1" {
		t.Skip("set LOCAL_INTEGRATION_TEST=1 inside the local stack to run")
	}
	cfg, err := LoadConfig()
	if err != nil {
		t.Fatal(err)
	}
	c, err := newClients(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	dlqURL := createQueue(ctx, t, c.sqs, "wish-tree-itest-dlq-"+suffix, nil)
	dlqARN := queueARN(ctx, t, c.sqs, dlqURL)
	redrive, _ := json.Marshal(map[string]any{"deadLetterTargetArn": dlqARN, "maxReceiveCount": 5})
	queueURL := createQueue(ctx, t, c.sqs, "wish-tree-itest-"+suffix, map[string]string{
		"VisibilityTimeout": "1",
		"RedrivePolicy":     string(redrive),
	})

	send := func(body string) string {
		out, err := c.sqs.SendMessage(ctx, &sqs.SendMessageInput{QueueUrl: aws.String(queueURL), MessageBody: aws.String(body)})
		if err != nil {
			t.Fatal(err)
		}
		return aws.ToString(out.MessageId)
	}
	okID := send("ok")
	badID := send("fail")

	handled := map[string]int{}
	consumer := &queueConsumer{
		sqs: c.sqs, queueURL: queueURL, queueARN: queueARN(ctx, t, c.sqs, queueURL),
		log: slog.New(slog.DiscardHandler), wait: 1, sleep: sleepCtx,
		handle: func(_ context.Context, ev events.SQSEvent) (events.SQSEventResponse, error) {
			var res events.SQSEventResponse
			for _, r := range ev.Records {
				handled[r.MessageId]++
				if r.Body == "fail" {
					res.BatchItemFailures = append(res.BatchItemFailures, events.SQSBatchItemFailure{ItemIdentifier: r.MessageId})
				}
			}
			return res, nil
		},
	}

	// Poll until the failing record has been received five times and moved to the DLQ.
	var moved []sqstypes.Message
	for ctx.Err() == nil && len(moved) == 0 {
		if _, err := consumer.poll(ctx); err != nil {
			t.Fatal(err)
		}
		out, err := c.sqs.ReceiveMessage(ctx, &sqs.ReceiveMessageInput{QueueUrl: aws.String(dlqURL), WaitTimeSeconds: 0})
		if err != nil {
			t.Fatal(err)
		}
		moved = out.Messages
	}
	if handled[okID] != 1 {
		t.Errorf("successful record handled %d times, want 1 (it must be deleted)", handled[okID])
	}
	if handled[badID] != 5 {
		t.Errorf("failed record handled %d times, want 5", handled[badID])
	}
	if len(moved) != 1 || aws.ToString(moved[0].Body) != "fail" {
		t.Fatalf("dead-letter queue holds %v", moved)
	}
	attrs, err := c.sqs.GetQueueAttributes(ctx, &sqs.GetQueueAttributesInput{
		QueueUrl:       aws.String(queueURL),
		AttributeNames: []sqstypes.QueueAttributeName{sqstypes.QueueAttributeNameApproximateNumberOfMessages, sqstypes.QueueAttributeNameApproximateNumberOfMessagesNotVisible},
	})
	if err != nil {
		t.Fatal(err)
	}
	if attrs.Attributes["ApproximateNumberOfMessages"] != "0" || attrs.Attributes["ApproximateNumberOfMessagesNotVisible"] != "0" {
		t.Errorf("queue not empty: %v", attrs.Attributes)
	}
}

func createQueue(ctx context.Context, t *testing.T, c *sqs.Client, name string, attrs map[string]string) string {
	t.Helper()
	out, err := c.CreateQueue(ctx, &sqs.CreateQueueInput{QueueName: aws.String(name), Attributes: attrs})
	if err != nil {
		t.Fatal(err)
	}
	url := aws.ToString(out.QueueUrl)
	t.Cleanup(func() {
		if _, err := c.DeleteQueue(context.Background(), &sqs.DeleteQueueInput{QueueUrl: aws.String(url)}); err != nil {
			t.Errorf("delete test queue %s: %v", name, err)
		}
	})
	return url
}

func queueARN(ctx context.Context, t *testing.T, c *sqs.Client, url string) string {
	t.Helper()
	out, err := c.GetQueueAttributes(ctx, &sqs.GetQueueAttributesInput{
		QueueUrl: aws.String(url), AttributeNames: []sqstypes.QueueAttributeName{sqstypes.QueueAttributeNameQueueArn},
	})
	if err != nil {
		t.Fatal(err)
	}
	return out.Attributes["QueueArn"]
}
