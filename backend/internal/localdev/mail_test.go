package localdev

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Cheetos-gif/wish-tree/backend/internal/mail"
)

func TestMailpitMailer(t *testing.T) {
	var got mailpitSend
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/v1/send" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = w.Write([]byte(`{"ID":"x"}`))
	}))
	defer srv.Close()
	m := mailpitMailer{endpoint: srv.URL, client: srv.Client()}
	msg := mail.Message{To: "donor@local.test", Subject: "Subject", Text: "Body", HTML: "<p>Body</p>"}
	if err := m.Send(context.Background(), msg); err != nil {
		t.Fatal(err)
	}
	if got.From.Email != "wish-tree@local.test" || len(got.To) != 1 || got.To[0].Email != "donor@local.test" || got.Subject != "Subject" || got.Text != "Body" || got.HTML != "<p>Body</p>" {
		t.Errorf("sent %+v", got)
	}
}

func TestMailpitFailureNamesOnlyTheStatus(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "echo donor@local.test", http.StatusBadGateway)
	}))
	defer srv.Close()
	m := mailpitMailer{endpoint: srv.URL, client: srv.Client()}
	err := m.Send(context.Background(), mail.Message{To: "donor@local.test", Subject: "Secret subject", Text: "Secret body"})
	if err == nil || !strings.Contains(err.Error(), "502") {
		t.Fatalf("err %v", err)
	}
	for _, s := range []string{"donor@local.test", "Secret"} {
		if strings.Contains(err.Error(), s) {
			t.Errorf("error leaks %q: %v", s, err)
		}
	}
	srv.Close()
	if err := m.Send(context.Background(), mail.Message{To: "donor@local.test"}); err == nil || strings.Contains(err.Error(), "donor@") {
		t.Errorf("unreachable mailpit: %v", err)
	}
}
