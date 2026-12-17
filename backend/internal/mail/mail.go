// Package mail sends plain-text emails through SES and holds the email templates.
package mail

import (
	"context"
	"fmt"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sesv2"
	"github.com/aws/aws-sdk-go-v2/service/sesv2/types"
)

// Message is one plain-text email. Plain text only, so wish text can't inject HTML.
type Message struct {
	To      string
	Subject string
	Text    string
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
	_, err := s.ses.SendEmail(ctx, &sesv2.SendEmailInput{
		FromEmailAddress: aws.String(s.from),
		Destination:      &types.Destination{ToAddresses: []string{m.To}},
		Content: &types.EmailContent{
			Simple: &types.Message{
				Subject: &types.Content{Data: aws.String(m.Subject), Charset: aws.String("UTF-8")},
				Body: &types.Body{
					Text: &types.Content{Data: aws.String(m.Text), Charset: aws.String("UTF-8")},
				},
			},
		},
	})
	if err != nil {
		return fmt.Errorf("ses send: %w", err) // no subject or recipient: personal data
	}
	return nil
}

// ClaimDetails fills the claim confirmation.
type ClaimDetails struct {
	To, DonorName, WishID, WishText, GiftIdea, NGOName, NGOAddress string
}

// ClaimConfirmation tells the donor where to send the gift: the NGO, never the child.
func ClaimConfirmation(d ClaimDetails) Message {
	lines := []string{
		"Hi " + d.DonorName + ",",
		"",
		"Thank you for claiming this wish:",
		`"` + d.WishText + `"`,
	}
	if d.GiftIdea != "" {
		lines = append(lines, "Gift idea: "+d.GiftIdea)
	}
	lines = append(lines,
		"",
		"Please send or drop off the gift at the NGO, not to the child:",
		d.NGOName,
		d.NGOAddress,
		"",
		"Write this reference on the package: "+d.WishID,
		"",
		"We will email you again when the gift reaches the child.",
		"",
		"Wish Tree",
	)
	return Message{To: d.To, Subject: "Thank you for claiming a wish on Wish Tree", Text: strings.Join(lines, "\n")}
}

// ThankYouDetails fills the delivery email.
type ThankYouDetails struct {
	To, DonorName, WishText string
	// ThankYouNoteURL is the CloudFront URL of the redacted note, or empty.
	ThankYouNoteURL string
}

// ThankYou tells the donor the gift was delivered and links the redacted thank-you note.
func ThankYou(d ThankYouDetails) Message {
	closing := "Thank you for making a child smile this Christmas."
	if d.ThankYouNoteURL != "" {
		closing = "The child wrote you a thank-you note: " + d.ThankYouNoteURL
	}
	text := strings.Join([]string{
		"Hi " + d.DonorName + ",",
		"",
		"The gift you sent for this wish has been delivered:",
		`"` + d.WishText + `"`,
		"",
		closing,
		"",
		"Wish Tree",
	}, "\n")
	return Message{To: d.To, Subject: "Your gift reached the child. Thank you!", Text: text}
}

// DropOffDetails fills the drop-off update sent when an NGO adds or changes its address
// after a donor claimed one of its wishes.
type DropOffDetails struct {
	To, DonorName, WishID, WishText, NGOName, NGOAddress string
}

// DropOffUpdate tells a donor where to send a gift they already claimed.
func DropOffUpdate(d DropOffDetails) Message {
	text := strings.Join([]string{
		"Hi " + d.DonorName + ",",
		"",
		"The NGO has shared where to send the gift for the wish you claimed:",
		`"` + d.WishText + `"`,
		"",
		"Please send or drop off the gift at the NGO, not to the child:",
		d.NGOName,
		d.NGOAddress,
		"",
		"Write this reference on the package: " + d.WishID,
		"",
		"Wish Tree",
	}, "\n")
	return Message{To: d.To, Subject: "Where to send your Wish Tree gift", Text: text}
}
