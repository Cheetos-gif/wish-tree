package localdev

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/Cheetos-gif/wish-tree/backend/internal/mail"
)

// localSender is the sender address of every local email.
const localSender = "wish-tree@local.test"

// mailpitMailer implements wish.Mailer with Mailpit's HTTP send API. It never logs a
// recipient, subject or body.
type mailpitMailer struct {
	endpoint string
	client   *http.Client
	timeout  time.Duration
}

type mailpitAddress struct {
	Email string `json:"Email"`
	Name  string `json:"Name,omitempty"`
}

type mailpitSend struct {
	From    mailpitAddress   `json:"From"`
	To      []mailpitAddress `json:"To"`
	Subject string           `json:"Subject"`
	Text    string           `json:"Text"`
	HTML    string           `json:"HTML,omitempty"`
}

// Send delivers m to Mailpit. A non-2xx answer is an error that names only the status, so
// callers (claim emails, the drop-off queue) see the failure and retry as in production.
func (m mailpitMailer) Send(ctx context.Context, msg mail.Message) error {
	timeout := m.timeout
	if timeout == 0 {
		timeout = 10 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	body, err := json.Marshal(mailpitSend{
		From:    mailpitAddress{Email: localSender, Name: "Wish Tree (local)"},
		To:      []mailpitAddress{{Email: msg.To}},
		Subject: msg.Subject,
		Text:    msg.Text,
		HTML:    msg.HTML,
	})
	if err != nil {
		return fmt.Errorf("encode local email: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.endpoint+"/api/v1/send", bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("local email request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := m.client.Do(req)
	if err != nil {
		// The URL error would include only the fixed endpoint, never the message.
		return fmt.Errorf("send local email: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return fmt.Errorf("send local email: mailpit answered %d", res.StatusCode)
	}
	return nil
}
