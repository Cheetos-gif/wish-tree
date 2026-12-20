// Package mail sends emails through SES and holds the email templates. Each email has an
// HTML part and a plain-text part, both in English and Hindi: the donor's language isn't
// stored, and the delivery and drop-off emails go out later, when NGO staff act.
package mail

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"html/template"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sesv2"
	"github.com/aws/aws-sdk-go-v2/service/sesv2/types"
)

// Message is one email. HTML is optional; Text is always sent, for old clients and spam
// filters.
type Message struct {
	To      string
	Subject string
	Text    string
	HTML    string
}

// SESAPI is the part of *sesv2.Client the Sender uses.
type SESAPI interface {
	SendEmail(ctx context.Context, in *sesv2.SendEmailInput, optFns ...func(*sesv2.Options)) (*sesv2.SendEmailOutput, error)
}

// Sender sends through SES from a verified sender address.
type Sender struct {
	ses  SESAPI
	from string
}

// NewSender returns a Sender.
func NewSender(ses SESAPI, from string) *Sender {
	return &Sender{ses: ses, from: from}
}

// Send sends one message.
func (s *Sender) Send(ctx context.Context, m Message) error {
	body := &types.Body{Text: &types.Content{Data: aws.String(m.Text), Charset: aws.String("UTF-8")}}
	if m.HTML != "" {
		body.Html = &types.Content{Data: aws.String(m.HTML), Charset: aws.String("UTF-8")}
	}
	_, err := s.ses.SendEmail(ctx, &sesv2.SendEmailInput{
		FromEmailAddress: aws.String(s.from),
		Destination:      &types.Destination{ToAddresses: []string{m.To}},
		Content: &types.EmailContent{
			Simple: &types.Message{
				Subject: &types.Content{Data: aws.String(m.Subject), Charset: aws.String("UTF-8")},
				Body:    body,
			},
		},
	})
	if err != nil {
		return fmt.Errorf("ses send: %w", err) // no subject or recipient: personal data
	}
	return nil
}

// part is one language's part of an email.
type part struct {
	Lang, Greeting string
	Lines          []string
}

// email is what the layout renders. Every field is plain text: html/template escapes it, so
// wish text or an NGO address can't inject HTML. Only redacted images are ever passed in.
type email struct {
	Subject, Preheader string
	LogoURL, LogoAlt   string // the hosted header logo; message fills them in
	ImageURL, ImageAlt string // redacted wish or thank-you note image, or empty
	Parts              []part // English, then Hindi
	Quote, GiftIdea    string // the wish as published
	NGOName, NGOAddr   string // where to send the gift, or empty
	Reference          string
	LinkURL, LinkText  string // a button, or empty
}

// LogoURL is the header logo: the web app's public 192 px icon, hosted, not attached, so the
// email stays small. Many clients block remote images, so the layout also has a text wordmark
// and the image has alt text.
const LogoURL = "https://wish-tree.upayan.dev/icons/icon-192.png"

// langs is the order the languages appear in every email.
var langs = []string{"en", "hi"}

//go:embed messages.json
var messagesJSON []byte

// messages is all the email text: key -> language -> text.
var messages = mustLoadMessages(messagesJSON)

func mustLoadMessages(b []byte) map[string]map[string]string {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		panic(fmt.Sprintf("mail: messages.json: %v", err))
	}
	out := map[string]map[string]string{}
	for key, v := range raw {
		if strings.HasPrefix(key, "_") {
			continue // comments
		}
		var m map[string]string
		if err := json.Unmarshal(v, &m); err != nil {
			panic(fmt.Sprintf("mail: messages.json %q: %v", key, err))
		}
		for _, l := range langs {
			if strings.TrimSpace(m[l]) == "" {
				panic(fmt.Sprintf("mail: messages.json %q has no %q text", key, l))
			}
		}
		out[key] = m
	}
	return out
}

// tr is the text of key in lang. {name} is replaced with name, if given. A missing key shows
// as !missing:key!, which the tests catch.
func tr(key, lang string, name ...string) string {
	m, ok := messages[key]
	if !ok {
		return "!missing:" + key + "!"
	}
	if len(name) > 0 {
		return strings.ReplaceAll(m[lang], "{name}", name[0])
	}
	return m[lang]
}

// both is key in every language, for one-line text such as a subject: "English / हिंदी".
func both(key string) string {
	out := make([]string, len(langs))
	for i, l := range langs {
		out[i] = tr(key, l)
	}
	return strings.Join(out, " / ")
}

// parts is the greeting and the lines of keys, once per language.
func parts(name string, keys ...string) []part {
	out := make([]part, len(langs))
	for i, l := range langs {
		g := tr("greeting.noName", l)
		if name != "" {
			g = tr("greeting", l, name)
		}
		lines := make([]string, len(keys))
		for j, k := range keys {
			lines[j] = tr(k, l)
		}
		out[i] = part{Lang: l, Greeting: g, Lines: lines}
	}
	return out
}

//go:embed layout.html
var layoutHTML string

var layout = template.Must(template.New("email").Funcs(template.FuncMap{
	"lines": func(s string) []string { return strings.Split(s, "\n") },
	"t":     func(key, lang string) string { return tr(key, lang) },
	"both":  both,
}).Parse(layoutHTML))

// message renders e into both parts.
func (e email) message(to string) Message {
	e.LogoURL, e.LogoAlt = LogoURL, both("alt.logo")
	var html bytes.Buffer
	if err := layout.Execute(&html, e); err != nil {
		// The template is fixed and the data is strings, so this only fails on a code bug.
		// The text part still goes out.
		html.Reset()
	}
	return Message{To: to, Subject: e.Subject, Text: e.text(), HTML: html.String()}
}

// text is the plain-text part, in the same order as the HTML.
func (e email) text() string {
	var l []string
	for _, p := range e.Parts {
		l = append(append(append(l, p.Greeting, ""), p.Lines...), "")
	}
	if e.Quote != "" {
		l = append(l, `"`+e.Quote+`"`)
	}
	if e.GiftIdea != "" {
		l = append(l, both("label.giftIdea")+": "+e.GiftIdea)
	}
	if e.NGOName != "" || e.NGOAddr != "" {
		l = append(l, "", both("label.sendTo")+":", e.NGOName, e.NGOAddr)
	}
	if e.Reference != "" {
		l = append(l, "", both("label.reference")+": "+e.Reference)
	}
	if e.LinkURL != "" {
		l = append(l, "", e.LinkText+": "+e.LinkURL)
	}
	l = append(l, "", tr("brand", "en")+" · "+tr("brand", "hi"))
	for _, lang := range langs {
		l = append(l, tr("footer.why", lang))
	}
	return strings.Join(l, "\n") + "\n"
}

// ClaimDetails fills the claim confirmation.
type ClaimDetails struct {
	To, DonorName, WishID, WishText, GiftIdea, NGOName, NGOAddress string
	ImageURL                                                       string // redacted wish image, or empty
}

// ClaimConfirmation tells the donor where to send the gift: the NGO, never the child.
func ClaimConfirmation(d ClaimDetails) Message {
	return email{
		Subject: both("claim.subject"), Preheader: both("claim.preheader"),
		ImageURL: d.ImageURL, ImageAlt: both("alt.wish"),
		Parts: parts(d.DonorName, "claim.thanks", "sendToNGO", "claim.next"),
		Quote: d.WishText, GiftIdea: d.GiftIdea, NGOName: d.NGOName, NGOAddr: d.NGOAddress, Reference: d.WishID,
	}.message(d.To)
}

// ThankYouDetails fills the delivery email.
type ThankYouDetails struct {
	To, DonorName, WishText string
	// ThankYouNoteURL is the URL of the redacted note, or empty.
	ThankYouNoteURL string
}

// ThankYou tells the donor the gift was delivered and shows the redacted thank-you note.
func ThankYou(d ThankYouDetails) Message {
	e := email{
		Subject: both("delivered.subject"), Preheader: both("delivered.preheader"),
		Parts: parts(d.DonorName, "delivered.done", "delivered.thanks"),
		Quote: d.WishText,
	}
	if d.ThankYouNoteURL != "" {
		e.ImageURL, e.ImageAlt = d.ThankYouNoteURL, both("alt.note")
		e.Parts = parts(d.DonorName, "delivered.done", "delivered.thanks", "delivered.note")
		e.LinkURL, e.LinkText = d.ThankYouNoteURL, both("delivered.noteButton")
	}
	return e.message(d.To)
}

// DropOffDetails fills the drop-off update sent when an NGO adds or changes its address
// after a donor claimed one of its wishes.
type DropOffDetails struct {
	To, DonorName, WishID, WishText, NGOName, NGOAddress string
	ImageURL                                             string // redacted wish image, or empty
}

// DropOffUpdate tells a donor where to send a gift they already claimed.
func DropOffUpdate(d DropOffDetails) Message {
	return email{
		Subject: both("dropOff.subject"), Preheader: both("dropOff.preheader"),
		ImageURL: d.ImageURL, ImageAlt: both("alt.wish"),
		Parts: parts(d.DonorName, "dropOff.shared", "sendToNGO"),
		Quote: d.WishText, NGOName: d.NGOName, NGOAddr: d.NGOAddress, Reference: d.WishID,
	}.message(d.To)
}
