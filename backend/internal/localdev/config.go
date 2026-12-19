// Package localdev runs the existing API handlers over plain HTTP against local emulators
// (DynamoDB Local, SeaweedFS S3, ElasticMQ and Mailpit). It is a development composition
// root only: production keeps app.New, Cognito and the Lambda entry points.
package localdev

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strings"

	"github.com/Cheetos-gif/wish-tree/backend/internal/store"
)

// Fixed names of the local resources. They never point at an AWS account.
const (
	WishesTable    = "wish-tree-local-wishes"
	NGOsTable      = "wish-tree-local-ngos"
	DonorsTable    = "wish-tree-local-donors"
	PushTable      = "wish-tree-local-push-subscriptions" // created for parity; push is off locally
	LettersBucket  = "wish-tree-local-letters"
	RedactedBucket = "wish-tree-local-redacted"
	DropOffQueue   = "wish-tree-local-dropoff"
	DropOffDLQ     = "wish-tree-local-dropoff-dlq"

	// Region and credentials only sign requests to the emulators. They are not secrets.
	Region          = "ap-southeast-2"
	accessKeyID     = "local"
	secretAccessKey = "local"

	// DefaultStateDir holds local sessions and the installation settings.
	DefaultStateDir = "/var/lib/wish-tree"
)

// Config is the local server's configuration. LoadConfig fills it from the environment.
type Config struct {
	// Listen is the HTTP address. 127.0.0.1:8080 unless --listen says otherwise.
	Listen string
	// SpecPath is openapi/openapi.yaml.
	SpecPath string
	// StateDir holds sessions.json and install.json.
	StateDir string
	// TablesFile is docker/local/dynamodb.json, the CreateTable inputs.
	TablesFile string

	DynamoDBEndpoint string
	S3Endpoint       string
	SQSEndpoint      string
	MailEndpoint     string
	// S3PublicEndpoint is the S3 address the browser uses for presigned upload and review URLs.
	S3PublicEndpoint string
	// WebOrigin is the Vite origin. The CDN base is WebOrigin + "/cdn".
	WebOrigin string

	Tables         store.Tables
	LettersBucket  string
	RedactedBucket string
	Queue          string
	DLQ            string
}

// CDNURL is the base URL of the redacted images, served by the local /cdn route through Vite.
func (c Config) CDNURL() string { return c.WebOrigin + "/cdn" }

// ErrNotLocal means APP_ENV is not "local".
var ErrNotLocal = errors.New("APP_ENV must be local: the local server never runs against AWS")

// LoadConfig reads the local configuration. It fails unless APP_ENV=local and every endpoint
// is a loopback address or one of the fixed Compose service names.
func LoadConfig() (Config, error) {
	return loadConfig(os.Getenv)
}

func loadConfig(getenv func(string) string) (Config, error) {
	if getenv("APP_ENV") != "local" {
		return Config{}, ErrNotLocal
	}
	get := func(key, def string) string {
		if v := strings.TrimSpace(getenv(key)); v != "" {
			return v
		}
		return def
	}
	cfg := Config{
		Listen:           "127.0.0.1:8080",
		SpecPath:         get("LOCAL_SPEC_PATH", "../openapi/openapi.yaml"),
		StateDir:         get("LOCAL_STATE_DIR", DefaultStateDir),
		TablesFile:       get("LOCAL_TABLES_FILE", "../docker/local/dynamodb.json"),
		DynamoDBEndpoint: get("LOCAL_DYNAMODB_ENDPOINT", "http://localhost:8000"),
		S3Endpoint:       get("LOCAL_S3_ENDPOINT", "http://localhost:8333"),
		SQSEndpoint:      get("LOCAL_SQS_ENDPOINT", "http://localhost:9324"),
		MailEndpoint:     get("LOCAL_MAIL_ENDPOINT", "http://localhost:8025"),
		S3PublicEndpoint: strings.TrimRight(get("LOCAL_S3_PUBLIC_ENDPOINT", "http://localhost:8333"), "/"),
		WebOrigin:        strings.TrimRight(get("LOCAL_WEB_ORIGIN", "http://localhost:5173"), "/"),
		Tables:           store.Tables{Wishes: WishesTable, NGOs: NGOsTable, Donors: DonorsTable},
		LettersBucket:    LettersBucket,
		RedactedBucket:   RedactedBucket,
		Queue:            DropOffQueue,
		DLQ:              DropOffDLQ,
	}
	return cfg, cfg.Validate()
}

// Validate rejects any endpoint that could reach AWS or another host.
func (c Config) Validate() error {
	services := []struct{ name, value, alias string }{
		{"LOCAL_DYNAMODB_ENDPOINT", c.DynamoDBEndpoint, "dynamodb"},
		{"LOCAL_S3_ENDPOINT", c.S3Endpoint, "s3"},
		{"LOCAL_SQS_ENDPOINT", c.SQSEndpoint, "sqs"},
		{"LOCAL_MAIL_ENDPOINT", c.MailEndpoint, "mailpit"},
	}
	for _, s := range services {
		if err := checkEndpoint(s.value, s.alias); err != nil {
			return fmt.Errorf("%s: %w", s.name, err)
		}
	}
	// Browser-facing addresses must be loopback: the browser runs on the developer's machine.
	if err := checkOrigin(c.S3PublicEndpoint); err != nil {
		return fmt.Errorf("LOCAL_S3_PUBLIC_ENDPOINT: %w", err)
	}
	if err := checkOrigin(c.WebOrigin); err != nil {
		return fmt.Errorf("LOCAL_WEB_ORIGIN: %w", err)
	}
	return nil
}

// checkEndpoint allows http(s) URLs whose host is loopback or exactly the service's Compose
// alias, with no user info, path, query or fragment.
func checkEndpoint(raw, alias string) error {
	u, err := parseBase(raw)
	if err != nil {
		return err
	}
	host := u.Hostname()
	if host == alias || isLoopback(host) {
		return nil
	}
	return fmt.Errorf("%q is not a local address (allowed: localhost, a loopback IP or %q)", raw, alias)
}

// checkOrigin allows only a loopback http(s) origin.
func checkOrigin(raw string) error {
	u, err := parseBase(raw)
	if err != nil {
		return err
	}
	if !isLoopback(u.Hostname()) {
		return fmt.Errorf("%q is not a loopback origin", raw)
	}
	return nil
}

func parseBase(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("%q is not a URL", raw)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("%q must start with http:// or https://", raw)
	}
	if u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.Host == "" {
		return nil, fmt.Errorf("%q must be a bare scheme://host[:port]", raw)
	}
	return u, nil
}

func isLoopback(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// loopbackOrigins are the origins the local session routes accept: the configured web origin
// and the same port on the other loopback spellings.
func (c Config) loopbackOrigins() map[string]bool {
	out := map[string]bool{c.WebOrigin: true}
	if u, err := url.Parse(c.WebOrigin); err == nil {
		port := u.Port()
		for _, h := range []string{"localhost", "127.0.0.1", "[::1]"} {
			o := u.Scheme + "://" + h
			if port != "" {
				o += ":" + port
			}
			out[o] = true
		}
	}
	return out
}
