package localdev

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	sqstypes "github.com/aws/aws-sdk-go-v2/service/sqs/types"

	"github.com/Cheetos-gif/wish-tree/backend/internal/handler"
	"github.com/Cheetos-gif/wish-tree/backend/internal/store"
	"github.com/Cheetos-gif/wish-tree/backend/internal/web"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// shutdownTimeout bounds a graceful HTTP shutdown.
const shutdownTimeout = 5 * time.Second

// Server is the local API: the production handlers behind net/http, plus the drop-off queue
// worker.
type Server struct {
	cfg      Config
	log      *slog.Logger
	http     *http.Server
	consumer *queueConsumer
}

// NewServer composes the production handlers with the local emulators. It fails when the
// configuration is not local, the spec and handlers disagree, local state is corrupt, or the
// data was created for other origins.
func NewServer(ctx context.Context, cfg Config, log *slog.Logger) (*Server, error) {
	if err := checkInstall(cfg); err != nil {
		return nil, err
	}
	c, err := newClients(cfg)
	if err != nil {
		return nil, err
	}
	sess, err := openSessions(cfg.StateDir, time.Now)
	if err != nil {
		return nil, err
	}
	doc, err := loadSpec(ctx, cfg.SpecPath)
	if err != nil {
		return nil, err
	}
	queueURL, err := c.sqs.GetQueueUrl(ctx, &sqs.GetQueueUrlInput{QueueName: aws.String(cfg.Queue)})
	if err != nil {
		return nil, fmt.Errorf("find queue %s (run init first): %w", cfg.Queue, err)
	}
	attrs, err := c.sqs.GetQueueAttributes(ctx, &sqs.GetQueueAttributesInput{
		QueueUrl:       queueURL.QueueUrl,
		AttributeNames: []sqstypes.QueueAttributeName{sqstypes.QueueAttributeNameQueueArn},
	})
	if err != nil {
		return nil, fmt.Errorf("read queue %s: %w", cfg.Queue, err)
	}

	st := store.New(c.dynamo, cfg.Tables)
	svc := wish.NewService(
		st,
		mailpitMailer{endpoint: cfg.MailEndpoint, client: c.http},
		store.NewObjects(c.s3, cfg.RedactedBucket),
		cfg.CDNURL(),
		wish.WithLogger(log),
		wish.WithLetters(store.NewLetters(c.s3, s3PresignClient(c), cfg.LettersBucket)),
		wish.WithDropOffQueue(store.NewDropOffQueue(c.sqs, aws.ToString(queueURL.QueueUrl))),
	)
	api := handler.New(handler.Deps{
		Wishes:        svc,
		Presigner:     s3PresignClient(c),
		LettersBucket: cfg.LettersBucket,
		Web:           web.Responder{AllowOrigin: cfg.WebOrigin, Log: log},
	})
	rt := &router{cfg: cfg, api: operations(api), sessions: sess, objects: c.s3, log: log}
	mux, err := rt.buildRoutes(doc)
	if err != nil {
		return nil, err
	}
	return &Server{
		cfg: cfg,
		log: log,
		http: &http.Server{
			Addr:              cfg.Listen,
			Handler:           mux,
			ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout:       30 * time.Second,
			WriteTimeout:      60 * time.Second,
			IdleTimeout:       120 * time.Second,
		},
		consumer: &queueConsumer{
			sqs:      c.sqs,
			queueURL: aws.ToString(queueURL.QueueUrl),
			queueARN: attrs.Attributes[string(sqstypes.QueueAttributeNameQueueArn)],
			handle:   api.SendDropOffEmails,
			log:      log,
			wait:     20,
			sleep:    sleepCtx,
		},
	}, nil
}

// Run serves HTTP and the queue worker until ctx is cancelled, then shuts down within five
// seconds.
func (s *Server) Run(ctx context.Context) error {
	ln, err := net.Listen("tcp", s.cfg.Listen)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", s.cfg.Listen, err)
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		s.consumer.run(ctx)
	}()

	serveErr := make(chan error, 1)
	go func() { serveErr <- s.http.Serve(ln) }()
	s.log.InfoContext(ctx, "local API listening", "addr", ln.Addr().String())

	select {
	case err := <-serveErr:
		cancel()
		wg.Wait()
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	}
	shutdownCtx, done := context.WithTimeout(context.Background(), shutdownTimeout)
	defer done()
	err = s.http.Shutdown(shutdownCtx)
	wg.Wait()
	if err != nil {
		return fmt.Errorf("shut down: %w", err)
	}
	return nil
}
