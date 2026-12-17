// Package config reads the Lambda environment set by the CDK stack.
package config

import (
	"fmt"
	"os"
)

// Config is the handlers' environment.
type Config struct {
	WishesTable    string
	NGOsTable      string
	DonorsTable    string
	LettersBucket  string
	RedactedBucket string
	CDNURL         string
	SenderEmail    string
	FrontendOrigin string
	DropOffQueue   string // SQS queue URL for drop-off address emails
}

// Load reads and checks the environment.
func Load() (Config, error) {
	c := Config{
		WishesTable:    os.Getenv("WISHES_TABLE"),
		NGOsTable:      os.Getenv("NGOS_TABLE"),
		DonorsTable:    os.Getenv("DONORS_TABLE"),
		LettersBucket:  os.Getenv("LETTERS_BUCKET"),
		RedactedBucket: os.Getenv("REDACTED_BUCKET"),
		CDNURL:         os.Getenv("CDN_URL"),
		SenderEmail:    os.Getenv("SES_SENDER_EMAIL"),
		FrontendOrigin: os.Getenv("FRONTEND_ORIGIN"),
		DropOffQueue:   os.Getenv("DROP_OFF_QUEUE_URL"),
	}
	required := map[string]string{
		"WISHES_TABLE":       c.WishesTable,
		"NGOS_TABLE":         c.NGOsTable,
		"DONORS_TABLE":       c.DonorsTable,
		"LETTERS_BUCKET":     c.LettersBucket,
		"REDACTED_BUCKET":    c.RedactedBucket,
		"CDN_URL":            c.CDNURL,
		"SES_SENDER_EMAIL":   c.SenderEmail,
		"DROP_OFF_QUEUE_URL": c.DropOffQueue,
	}
	for name, v := range required {
		if v == "" {
			return Config{}, fmt.Errorf("missing environment variable %s", name)
		}
	}
	return c, nil
}
