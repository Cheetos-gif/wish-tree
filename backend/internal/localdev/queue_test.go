package localdev

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	sqstypes "github.com/aws/aws-sdk-go-v2/service/sqs/types"
)

type fakeQueue struct {
	mu         sync.Mutex
	batches    [][]sqstypes.Message
	receiveErr error
	deleted    []string
	deleteFail bool
}

func (q *fakeQueue) ReceiveMessage(_ context.Context, in *sqs.ReceiveMessageInput, _ ...func(*sqs.Options)) (*sqs.ReceiveMessageOutput, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.receiveErr != nil {
		return nil, q.receiveErr
	}
	if in.MaxNumberOfMessages != 10 || aws.ToString(in.QueueUrl) != "http://sqs:9324/q" {
		return nil, errors.New("unexpected receive input")
	}
	if len(q.batches) == 0 {
		return &sqs.ReceiveMessageOutput{}, nil
	}
	b := q.batches[0]
	q.batches = q.batches[1:]
	return &sqs.ReceiveMessageOutput{Messages: b}, nil
}

func (q *fakeQueue) DeleteMessageBatch(_ context.Context, in *sqs.DeleteMessageBatchInput, _ ...func(*sqs.Options)) (*sqs.DeleteMessageBatchOutput, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	out := &sqs.DeleteMessageBatchOutput{}
	for _, e := range in.Entries {
		if q.deleteFail {
			out.Failed = append(out.Failed, sqstypes.BatchResultErrorEntry{Id: e.Id})
			continue
		}
		q.deleted = append(q.deleted, aws.ToString(e.ReceiptHandle))
	}
	return out, nil
}

func messages(ids ...string) []sqstypes.Message {
	var out []sqstypes.Message
	for _, id := range ids {
		out = append(out, sqstypes.Message{MessageId: aws.String(id), ReceiptHandle: aws.String("rh-" + id), Body: aws.String(`{"ngoId":"demo-ngo-1","wishId":"` + id + `"}`)})
	}
	return out
}

func newConsumer(q *fakeQueue, handle batchHandler) *queueConsumer {
	return &queueConsumer{sqs: q, queueURL: "http://sqs:9324/q", queueARN: "arn:q", handle: handle, log: slog.New(slog.DiscardHandler), wait: 0, sleep: sleepCtx}
}

func TestQueueDeletesOnlySuccessfulRecords(t *testing.T) {
	q := &fakeQueue{batches: [][]sqstypes.Message{messages("a", "b", "c")}}
	var seen events.SQSEvent
	c := newConsumer(q, func(_ context.Context, ev events.SQSEvent) (events.SQSEventResponse, error) {
		seen = ev
		return events.SQSEventResponse{BatchItemFailures: []events.SQSBatchItemFailure{{ItemIdentifier: "b"}}}, nil
	})
	n, err := c.poll(context.Background())
	if err != nil || n != 2 {
		t.Fatalf("poll: %d %v", n, err)
	}
	if len(seen.Records) != 3 || seen.Records[0].EventSourceARN != "arn:q" || seen.Records[1].Body == "" {
		t.Errorf("event %+v", seen)
	}
	if len(q.deleted) != 2 || q.deleted[0] != "rh-a" || q.deleted[1] != "rh-c" {
		t.Errorf("deleted %v", q.deleted)
	}
}

func TestQueueKeepsBatchOnWorkerError(t *testing.T) {
	q := &fakeQueue{batches: [][]sqstypes.Message{messages("a", "b")}}
	c := newConsumer(q, func(context.Context, events.SQSEvent) (events.SQSEventResponse, error) {
		return events.SQSEventResponse{}, errors.New("worker down")
	})
	if _, err := c.poll(context.Background()); err == nil {
		t.Fatal("want error")
	}
	if len(q.deleted) != 0 {
		t.Errorf("deleted %v", q.deleted)
	}
}

func TestQueueReportsFailedDeletes(t *testing.T) {
	q := &fakeQueue{batches: [][]sqstypes.Message{messages("a")}, deleteFail: true}
	c := newConsumer(q, func(context.Context, events.SQSEvent) (events.SQSEventResponse, error) {
		return events.SQSEventResponse{}, nil
	})
	if _, err := c.poll(context.Background()); err == nil {
		t.Fatal("want error for an undeleted record")
	}
}

func TestQueueRetriesWithBackoff(t *testing.T) {
	q := &fakeQueue{receiveErr: errors.New("connection refused")}
	ctx, cancel := context.WithCancel(context.Background())
	var pauses []time.Duration
	c := newConsumer(q, nil)
	c.sleep = func(_ context.Context, d time.Duration) error {
		pauses = append(pauses, d)
		if len(pauses) == 7 {
			cancel()
			return context.Canceled
		}
		return nil
	}
	done := make(chan struct{})
	go func() { c.run(ctx); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("consumer did not stop")
	}
	want := []time.Duration{1, 2, 4, 8, 16, 30, 30}
	for i, w := range want {
		if pauses[i] != w*time.Second {
			t.Fatalf("pauses %v", pauses)
		}
	}
}
