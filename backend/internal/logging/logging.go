// Package logging is the JSON logger every Lambda uses. It scrubs personal data before a
// record is written: email addresses anywhere in a message, attribute or error, and the
// whole value of attributes whose key names personal data (wish text, names, addresses).
// Handlers should not log that data in the first place; this is the safety net.
package logging

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"regexp"
	"strings"
)

// Redacted replaces scrubbed values.
const Redacted = "[redacted]"

var emailRE = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)

// sensitiveKeys are attribute keys whose values are never logged (compared lowercased).
var sensitiveKeys = map[string]bool{
	"email": true, "to": true, "from": true, "recipient": true, "destination": true,
	"name": true, "childname": true, "donorname": true, "username": true,
	"wishtext": true, "text": true, "body": true, "subject": true, "letter": true,
	"address": true, "ngoaddress": true, "school": true, "phone": true,
	"event": true, "request": true, "claims": true, "authorization": true,
}

// New returns a JSON logger on w that redacts personal data.
func New(w io.Writer) *slog.Logger {
	return slog.New(NewHandler(slog.NewJSONHandler(w, nil)))
}

// NewHandler wraps next with redaction.
func NewHandler(next slog.Handler) slog.Handler { return redactor{next: next} }

type redactor struct{ next slog.Handler }

func (h redactor) Enabled(ctx context.Context, l slog.Level) bool { return h.next.Enabled(ctx, l) }

func (h redactor) Handle(ctx context.Context, r slog.Record) error {
	out := slog.NewRecord(r.Time, r.Level, scrub(r.Message), r.PC)
	r.Attrs(func(a slog.Attr) bool {
		out.AddAttrs(redactAttr(a))
		return true
	})
	return h.next.Handle(ctx, out)
}

func (h redactor) WithAttrs(attrs []slog.Attr) slog.Handler {
	clean := make([]slog.Attr, len(attrs))
	for i, a := range attrs {
		clean[i] = redactAttr(a)
	}
	return redactor{next: h.next.WithAttrs(clean)}
}

func (h redactor) WithGroup(name string) slog.Handler { return redactor{next: h.next.WithGroup(name)} }

func scrub(s string) string { return emailRE.ReplaceAllString(s, "[email]") }

func redactAttr(a slog.Attr) slog.Attr {
	if sensitiveKeys[strings.ToLower(a.Key)] {
		return slog.String(a.Key, Redacted)
	}
	v := a.Value.Resolve()
	switch v.Kind() {
	case slog.KindString:
		return slog.String(a.Key, scrub(v.String()))
	case slog.KindGroup:
		attrs := v.Group()
		clean := make([]any, len(attrs))
		for i, g := range attrs {
			clean[i] = redactAttr(g)
		}
		return slog.Group(a.Key, clean...)
	case slog.KindAny:
		// Errors and other values are logged as their scrubbed text, never as structs.
		if err, ok := v.Any().(error); ok {
			return slog.String(a.Key, scrub(err.Error()))
		}
		return slog.String(a.Key, scrub(fmt.Sprint(v.Any())))
	default:
		return slog.Attr{Key: a.Key, Value: v}
	}
}
