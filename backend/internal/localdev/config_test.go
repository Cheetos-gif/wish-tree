package localdev

import (
	"errors"
	"strings"
	"testing"
)

func envFrom(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestLoadConfigRequiresLocalAppEnv(t *testing.T) {
	for _, v := range []string{"", "production", "LOCAL", "dev"} {
		if _, err := loadConfig(envFrom(map[string]string{"APP_ENV": v})); !errors.Is(err, ErrNotLocal) {
			t.Errorf("APP_ENV=%q: %v", v, err)
		}
	}
	cfg, err := loadConfig(envFrom(map[string]string{"APP_ENV": "local"}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Listen != "127.0.0.1:8080" || cfg.CDNURL() != "http://localhost:5173/cdn" || cfg.Tables.Wishes != "wish-tree-local-wishes" {
		t.Errorf("defaults %+v", cfg)
	}
}

func TestLoadConfigRejectsNonLocalEndpoints(t *testing.T) {
	tests := []struct {
		key, value string
		ok         bool
	}{
		{"LOCAL_DYNAMODB_ENDPOINT", "http://dynamodb:8000", true},
		{"LOCAL_S3_ENDPOINT", "http://s3:8333", true},
		{"LOCAL_SQS_ENDPOINT", "http://sqs:9324", true},
		{"LOCAL_MAIL_ENDPOINT", "http://mailpit:8025", true},
		{"LOCAL_SQS_ENDPOINT", "http://127.0.0.1:9324", true},
		{"LOCAL_SQS_ENDPOINT", "http://[::1]:9324", true},
		{"LOCAL_DYNAMODB_ENDPOINT", "https://dynamodb.ap-southeast-2.amazonaws.com", false},
		{"LOCAL_S3_ENDPOINT", "https://s3.amazonaws.com", false},
		{"LOCAL_SQS_ENDPOINT", "http://sqs.example.com:9324", false},
		{"LOCAL_SQS_ENDPOINT", "http://10.0.0.5:9324", false},
		{"LOCAL_SQS_ENDPOINT", "http://s3:9324", false}, // another service's alias
		{"LOCAL_MAIL_ENDPOINT", "http://user:pw@localhost:8025", false},
		{"LOCAL_MAIL_ENDPOINT", "http://localhost:8025/api", false},
		{"LOCAL_MAIL_ENDPOINT", "ftp://localhost:8025", false},
		{"LOCAL_DYNAMODB_ENDPOINT", "http://localhost.amazonaws.com", false},
		{"LOCAL_WEB_ORIGIN", "http://localhost:15173", true},
		{"LOCAL_WEB_ORIGIN", "http://web:5173", false},
		{"LOCAL_WEB_ORIGIN", "https://wish-tree.example.org", false},
		{"LOCAL_S3_PUBLIC_ENDPOINT", "http://s3:8333", false},
		{"LOCAL_S3_PUBLIC_ENDPOINT", "http://127.0.0.1:18333", true},
	}
	for _, tc := range tests {
		_, err := loadConfig(envFrom(map[string]string{"APP_ENV": "local", tc.key: tc.value}))
		if (err == nil) != tc.ok {
			t.Errorf("%s=%s: err %v", tc.key, tc.value, err)
		}
		if err != nil && !strings.Contains(err.Error(), tc.key) {
			t.Errorf("error does not name %s: %v", tc.key, err)
		}
	}
}

func TestNewClientsRefusesInvalidConfig(t *testing.T) {
	cfg := testConfig(t)
	cfg.S3Endpoint = "https://s3.amazonaws.com"
	if _, err := newClients(cfg); err == nil {
		t.Error("newClients accepted an AWS endpoint")
	}
}
