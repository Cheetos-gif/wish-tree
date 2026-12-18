package localdev

import (
	"errors"
	"net/http"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/ratelimit"
	"github.com/aws/aws-sdk-go-v2/aws/retry"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
)

// clients are the SDK clients for the local emulators.
type clients struct {
	dynamo *dynamodb.Client
	// s3 reaches the S3 emulator inside the network, for object operations.
	s3 *s3.Client
	// publicS3 is only used to presign: its URLs carry the browser-facing endpoint. Signed URLs
	// are never rewritten afterwards.
	publicS3 *s3.Client
	sqs      *sqs.Client
	http     *http.Client
	presign  *s3.PresignClient
}

var errRedirect = errors.New("local clients do not follow redirects")

// newHTTPClient is the outbound client for emulators and Mailpit: bounded, no redirects, no
// proxy from the environment (the emulators are on the local network).
func newHTTPClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &http.Client{
		Transport: transport,
		Timeout:   60 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errRedirect
		},
	}
}

// awsConfig is built by hand: no shared config files, no environment credentials, no instance
// metadata. Only the fixed local credentials and region.
func awsConfig(httpClient *http.Client) aws.Config {
	return aws.Config{
		Region:      Region,
		Credentials: credentials.NewStaticCredentialsProvider(accessKeyID, secretAccessKey, ""),
		HTTPClient:  httpClient,
		// Emulators restart during development; a client-side retry budget would turn a short
		// restart into lasting "retry quota exceeded" errors.
		Retryer: func() aws.Retryer {
			return retry.NewStandard(func(o *retry.StandardOptions) { o.RateLimiter = ratelimit.None })
		},
		// The S3 emulator does not need the newer default checksums.
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
		ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
	}
}

func newClients(cfg Config) (*clients, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	hc := newHTTPClient()
	ac := awsConfig(hc)
	s3Client := func(endpoint string) *s3.Client {
		return s3.NewFromConfig(ac, func(o *s3.Options) {
			o.BaseEndpoint = aws.String(endpoint)
			o.UsePathStyle = true
		})
	}
	return &clients{
		dynamo: dynamodb.NewFromConfig(ac, func(o *dynamodb.Options) {
			o.BaseEndpoint = aws.String(cfg.DynamoDBEndpoint)
		}),
		s3:       s3Client(cfg.S3Endpoint),
		publicS3: s3Client(cfg.S3PublicEndpoint),
		sqs: sqs.NewFromConfig(ac, func(o *sqs.Options) {
			o.BaseEndpoint = aws.String(cfg.SQSEndpoint)
		}),
		http: hc,
	}, nil
}

// s3PresignClient signs with the browser-facing endpoint, so upload forms and review URLs point
// at the published S3 port. Signed URLs are used as signed.
func s3PresignClient(c *clients) *s3.PresignClient {
	if c.presign == nil {
		c.presign = s3.NewPresignClient(c.publicS3)
	}
	return c.presign
}
