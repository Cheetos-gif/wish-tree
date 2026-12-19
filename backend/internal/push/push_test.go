package push_test

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/SherClockHolmes/webpush-go"

	"github.com/Cheetos-gif/wish-tree/backend/internal/push"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

func TestSend(t *testing.T) {
	priv, pub, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	browser, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	auth := make([]byte, 16)
	_, _ = rand.Read(auth)
	enc := base64.RawURLEncoding.EncodeToString

	tests := []struct {
		name     string
		status   int
		wantGone bool
		wantErr  bool
	}{
		{"accepted", http.StatusCreated, false, false},
		{"expired", http.StatusGone, true, false},
		{"unknown", http.StatusNotFound, true, false},
		{"push service down", http.StatusInternalServerError, false, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var loads atomic.Int32
			var gotAuth, gotTTL string
			var gotBody []byte
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotAuth, gotTTL = r.Header.Get("Authorization"), r.Header.Get("TTL")
				gotBody, _ = io.ReadAll(r.Body)
				w.WriteHeader(tt.status)
			}))
			defer srv.Close()
			s := push.NewSender(pub, "wishtree@example.com", func(context.Context) (string, error) {
				loads.Add(1)
				return priv, nil
			}, srv.Client())
			sub := wish.PushSubscription{Endpoint: srv.URL, P256dh: enc(browser.PublicKey().Bytes()), Auth: enc(auth)}
			for range 2 {
				gone, err := s.Send(context.Background(), sub, []byte(`{"title":"secret-free"}`))
				if gone != tt.wantGone || (err != nil) != tt.wantErr {
					t.Fatalf("gone=%v err=%v", gone, err)
				}
			}
			if loads.Load() != 1 {
				t.Errorf("key loaded %d times", loads.Load())
			}
			if !strings.HasPrefix(gotAuth, "vapid t=") || gotTTL != "86400" {
				t.Errorf("auth %q ttl %q", gotAuth, gotTTL)
			}
			if strings.Contains(string(gotBody), "secret-free") {
				t.Error("payload sent unencrypted")
			}
		})
	}
}
