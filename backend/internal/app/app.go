// Package app wires the real AWS clients into the handlers. Clients are created per
// Lambda cold start in main, never at package level.
package app

import (
	"context"
	"fmt"
	"log/slog"
	"os"

	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/sesv2"
	"github.com/aws/aws-sdk-go-v2/service/sqs"

	"github.com/Cheetos-gif/wish-tree/backend/internal/config"
	"github.com/Cheetos-gif/wish-tree/backend/internal/handler"
	"github.com/Cheetos-gif/wish-tree/backend/internal/logging"
	"github.com/Cheetos-gif/wish-tree/backend/internal/mail"
	"github.com/Cheetos-gif/wish-tree/backend/internal/store"
	"github.com/Cheetos-gif/wish-tree/backend/internal/web"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// Logger is the JSON logger used by every Lambda. It redacts personal data and is also
// set as the default logger, so nothing logs around it.
func Logger() *slog.Logger {
	l := logging.New(os.Stdout)
	slog.SetDefault(l)
	return l
}

// New builds the handlers with real AWS clients.
func New(ctx context.Context, log *slog.Logger) (*handler.API, error) {
	cfg, err := config.Load()
	if err != nil {
		return nil, fmt.Errorf("load config: %w", err)
	}
	awsCfg, err := awsconfig.LoadDefaultConfig(ctx)
	if err != nil {
		return nil, fmt.Errorf("load aws config: %w", err)
	}
	s3Client := s3.NewFromConfig(awsCfg)
	presign := s3.NewPresignClient(s3Client)
	st := store.New(dynamodb.NewFromConfig(awsCfg), store.Tables{
		Wishes: cfg.WishesTable, NGOs: cfg.NGOsTable, Donors: cfg.DonorsTable,
	})
	svc := wish.NewService(
		st,
		mail.NewSender(sesv2.NewFromConfig(awsCfg), cfg.SenderEmail),
		store.NewObjects(s3Client, cfg.RedactedBucket),
		cfg.CDNURL,
		wish.WithLogger(log),
		wish.WithLetters(store.NewLetters(s3Client, presign, cfg.LettersBucket)),
		wish.WithDropOffQueue(store.NewDropOffQueue(sqs.NewFromConfig(awsCfg), cfg.DropOffQueue)),
	)
	return handler.New(handler.Deps{
		Wishes:        svc,
		Presigner:     presign,
		LettersBucket: cfg.LettersBucket,
		Web:           web.Responder{AllowOrigin: cfg.FrontendOrigin, Log: log},
	}), nil
}
