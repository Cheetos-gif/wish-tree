// Package app wires the real AWS clients into the handlers. Clients are created per
// Lambda cold start in main, never at package level.
package app

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	cip "github.com/aws/aws-sdk-go-v2/service/cognitoidentityprovider"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/sesv2"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	"github.com/aws/aws-sdk-go-v2/service/ssm"

	"github.com/Cheetos-gif/wish-tree/backend/internal/config"
	"github.com/Cheetos-gif/wish-tree/backend/internal/handler"
	"github.com/Cheetos-gif/wish-tree/backend/internal/logging"
	"github.com/Cheetos-gif/wish-tree/backend/internal/mail"
	"github.com/Cheetos-gif/wish-tree/backend/internal/push"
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
	sqsClient := sqs.NewFromConfig(awsCfg)
	pushWiring := wish.Push{
		PublicKey: cfg.VAPIDPublicKey,
		Store:     store.NewPushSubscriptions(dynamodb.NewFromConfig(awsCfg), cfg.PushTable),
		Queue:     store.NewPushQueue(sqsClient, cfg.PushQueue),
	}
	if cfg.VAPIDPublicKey != "" && cfg.VAPIDKeyParam != "" {
		pushWiring.Sender = push.NewSender(cfg.VAPIDPublicKey, cfg.SenderEmail,
			vapidKeyLoader(ssm.NewFromConfig(awsCfg), cfg.VAPIDKeyParam),
			&http.Client{Timeout: 10 * time.Second})
		pushWiring.Members = push.NewMembers(cip.NewFromConfig(awsCfg), cfg.UserPoolID)
	}
	svc := wish.NewService(
		st,
		mail.NewSender(sesv2.NewFromConfig(awsCfg), cfg.SenderEmail),
		store.NewObjects(s3Client, cfg.RedactedBucket),
		cfg.CDNURL,
		wish.WithLogger(log),
		wish.WithLetters(store.NewLetters(s3Client, presign, cfg.LettersBucket)),
		wish.WithDropOffQueue(store.NewDropOffQueue(sqsClient, cfg.DropOffQueue)),
		wish.WithPush(pushWiring),
	)
	return handler.New(handler.Deps{
		Wishes:        svc,
		Presigner:     presign,
		LettersBucket: cfg.LettersBucket,
		Web:           web.Responder{AllowOrigin: cfg.FrontendOrigin, Log: log},
	}), nil
}

// vapidKeyLoader reads the VAPID private key from an SSM SecureString.
func vapidKeyLoader(client *ssm.Client, name string) push.KeyLoader {
	return func(ctx context.Context) (string, error) {
		out, err := client.GetParameter(ctx, &ssm.GetParameterInput{Name: &name, WithDecryption: aws.Bool(true)})
		if err != nil {
			return "", err
		}
		return aws.ToString(out.Parameter.Value), nil
	}
}
