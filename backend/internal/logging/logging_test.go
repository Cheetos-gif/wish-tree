package logging

import (
	"bytes"
	"errors"
	"log/slog"
	"strings"
	"testing"
)

func TestRedaction(t *testing.T) {
	// Fixtures only; not real people.
	const (
		email    = "asha.donor@example.com"
		wishText = "I want a red bicycle"
		child    = "Riya Sharma"
	)
	tests := []struct {
		name string
		log  func(*slog.Logger)
		keep string // must still appear
	}{
		{"email in message", func(l *slog.Logger) { l.Info("mail to " + email) }, "mail to [email]"},
		{"email in error", func(l *slog.Logger) {
			l.Error("send email failed", "err", errors.New("ses: address "+email+" not verified"))
		}, "address [email] not verified"},
		{"email in string attr", func(l *slog.Logger) { l.Info("x", "detail", "from "+email) }, "from [email]"},
		{"sensitive key", func(l *slog.Logger) { l.Info("x", "wishText", wishText, "wishId", "w1") }, `"wishId":"w1"`},
		{"sensitive key any case", func(l *slog.Logger) { l.Info("x", "ChildName", child) }, `"ChildName":"[redacted]"`},
		{"nested group", func(l *slog.Logger) { l.Info("x", slog.Group("donor", "email", email, "id", "d1")) }, `"id":"d1"`},
		{"with attrs", func(l *slog.Logger) { l.With("to", email).Info("x") }, `"to":"[redacted]"`},
		{"struct value", func(l *slog.Logger) { l.Info("x", "v", struct{ E string }{email}) }, "[email]"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var buf bytes.Buffer
			tt.log(New(&buf))
			out := buf.String()
			for _, secret := range []string{email, wishText, child} {
				if strings.Contains(out, secret) {
					t.Errorf("log contains %q: %s", secret, out)
				}
			}
			if !strings.Contains(out, tt.keep) {
				t.Errorf("log lost %q: %s", tt.keep, out)
			}
		})
	}
}
