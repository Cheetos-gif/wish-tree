package mail_test

import (
	"context"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sesv2"

	"github.com/Cheetos-gif/wish-tree/backend/internal/mail"
)

const (
	img     = "https://cdn.example.net/wishes/ngo-a/u1.jpg"
	note    = "https://cdn.example.net/thank-you/w1/n1.jpg"
	hostile = `<script>alert(1)</script>`
)

func TestTemplates(t *testing.T) {
	tests := []struct {
		name     string
		msg      mail.Message
		wantBoth []string // in the text and the HTML
		wantHTML []string
		notHTML  []string
	}{
		{
			name: "claim",
			msg: mail.ClaimConfirmation(mail.ClaimDetails{
				To: "d@example.com", DonorName: "Asha", WishID: "w1", WishText: "A red bicycle " + hostile,
				GiftIdea: "Bicycle", NGOName: "Hope Home", NGOAddress: "1 Hill Road\nSiliguri", ImageURL: img,
			}),
			wantBoth: []string{"Hi Asha,", "नमस्ते Asha,", "Hope Home", "Siliguri", "w1", "Bicycle", "not to the child", "बच्चे को नहीं"},
			wantHTML: []string{`src="` + img + `"`, "1 Hill Road<br />Siliguri", "&lt;script&gt;", `lang="hi"`},
			notHTML:  []string{hostile},
		},
		{
			name: "drop-off update",
			msg: mail.DropOffUpdate(mail.DropOffDetails{
				To: "d@example.com", DonorName: "Asha", WishID: "w1", WishText: "A doll",
				NGOName: "Hope Home <b>", NGOAddress: "2 New Road", ImageURL: img,
			}),
			wantBoth: []string{"2 New Road", "w1", "The NGO has shared", "संस्था ने बताया"},
			wantHTML: []string{"Hope Home &lt;b&gt;"},
			notHTML:  []string{"Hope Home <b>"},
		},
		{
			name:     "delivered with a note",
			msg:      mail.ThankYou(mail.ThankYouDetails{To: "d@example.com", DonorName: "Asha", WishText: "A doll", ThankYouNoteURL: note}),
			wantBoth: []string{"Thank you for making a child smile", "धन्यवाद-पत्र", note},
			wantHTML: []string{`src="` + note + `"`, `href="` + note + `"`},
		},
		{
			name:     "delivered without a note",
			msg:      mail.ThankYou(mail.ThankYouDetails{To: "d@example.com", WishText: "A doll"}),
			wantBoth: []string{"Hi,", "नमस्ते,", "Thank you for making a child smile"},
			notHTML:  []string{"with names hidden", "<a "}, // the logo is the only image
		},
		{
			name:     "an unsafe image URL is neutralised",
			msg:      mail.ClaimConfirmation(mail.ClaimDetails{To: "d@example.com", WishID: "w1", ImageURL: "javascript:alert(1)"}),
			wantHTML: []string{"#ZgotmplZ"},
			notHTML:  []string{"javascript:"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.msg.To != "d@example.com" || tt.msg.Subject == "" || tt.msg.HTML == "" {
				t.Fatalf("message %+v", tt.msg)
			}
			for _, part := range []string{tt.msg.Subject, tt.msg.Text, tt.msg.HTML} {
				if strings.Contains(part, "!missing:") {
					t.Errorf("a key is missing from messages.json: %s", part)
				}
			}
			// Every email has the hosted logo, with alt text, as an image link, not an attachment.
			logo := `src="` + mail.LogoURL + `"`
			if !strings.Contains(tt.msg.HTML, logo) || !strings.Contains(tt.msg.HTML, `alt="Wish Tree logo / विश ट्री का लोगो"`) {
				t.Errorf("HTML has no logo with alt text")
			}
			if strings.Contains(tt.msg.Text, mail.LogoURL) {
				t.Errorf("text part contains the logo URL")
			}
			if strings.Contains(tt.msg.HTML, "<svg") || strings.Contains(tt.msg.HTML, "data:image") {
				t.Errorf("HTML has an inline image")
			}
			for _, s := range tt.wantBoth {
				if !strings.Contains(tt.msg.Text, s) || !strings.Contains(tt.msg.HTML, s) {
					t.Errorf("missing %q (text has it: %v)", s, strings.Contains(tt.msg.Text, s))
				}
			}
			for _, s := range tt.wantHTML {
				if !strings.Contains(tt.msg.HTML, s) {
					t.Errorf("HTML missing %q", s)
				}
			}
			for _, s := range tt.notHTML {
				if strings.Contains(tt.msg.HTML, s) {
					t.Errorf("HTML contains %q", s)
				}
			}
		})
	}
}

type fakeSES struct{ in *sesv2.SendEmailInput }

func (f *fakeSES) SendEmail(_ context.Context, in *sesv2.SendEmailInput, _ ...func(*sesv2.Options)) (*sesv2.SendEmailOutput, error) {
	f.in = in
	return &sesv2.SendEmailOutput{}, nil
}

func TestSendIncludesBothParts(t *testing.T) {
	for _, html := range []string{"<p>hi</p>", ""} {
		f := &fakeSES{}
		if err := mail.NewSender(f, "wishtree@example.com").Send(context.Background(), mail.Message{To: "d@example.com", Subject: "s", Text: "hi", HTML: html}); err != nil {
			t.Fatal(err)
		}
		body := f.in.Content.Simple.Body
		if aws.ToString(body.Text.Data) != "hi" {
			t.Error("text part missing")
		}
		if (body.Html != nil) != (html != "") || (body.Html != nil && aws.ToString(body.Html.Data) != html) {
			t.Errorf("html part for %q: %+v", html, body.Html)
		}
	}
}
