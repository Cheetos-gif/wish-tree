// Package wish holds the domain model and the business rules: the status flow, ownership,
// and what each audience may see.
package wish

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"

	"github.com/Cheetos-gif/wish-tree/backend/internal/api"
)

// Status is the wish lifecycle state. Values come from the OpenAPI spec.
type Status = api.WishStatus

const (
	PendingReview = api.WishStatusPendingReview
	Open          = api.WishStatusOpen
	Claimed       = api.WishStatusClaimed
	GiftReceived  = api.WishStatusGiftReceived
	Delivered     = api.WishStatusDelivered
	Rejected      = api.WishStatusRejected
)

// transitions lists the only allowed moves. Mirrors WISH_STATUS_TRANSITIONS in shared/.
var transitions = map[Status][]Status{
	PendingReview: {Open, Rejected},
	Open:          {Claimed},
	Claimed:       {GiftReceived},
	GiftReceived:  {Delivered},
}

// CanTransition reports whether a wish may move from one status to another.
func CanTransition(from, to Status) bool {
	return slices.Contains(transitions[from], to)
}

// IsPublic reports whether wishes in this status may be shown to anyone.
func IsPublic(s Status) bool {
	return s.Valid() && s != PendingReview && s != Rejected
}

// Wish is the DynamoDB item in the Wishes table. Attributes the pipeline may add later
// (child name, school, address, ...) are not decoded, so they can never reach a response.
type Wish struct {
	WishID           string   `dynamodbav:"wishId"`
	NGOID            string   `dynamodbav:"ngoId"`
	Status           Status   `dynamodbav:"status"`
	City             string   `dynamodbav:"city"`
	WishText         string   `dynamodbav:"wishText"`
	ChildAge         *int     `dynamodbav:"childAge,omitempty"`
	GiftIdea         *string  `dynamodbav:"giftIdea,omitempty"`
	GiftPrice        *float64 `dynamodbav:"giftPrice,omitempty"`
	OriginalImageKey string   `dynamodbav:"originalImageKey"`
	RedactedImageURL *string  `dynamodbav:"redactedImageUrl,omitempty"`
	DonorID          *string  `dynamodbav:"donorId,omitempty"`
	ThankYouNoteURL  *string  `dynamodbav:"thankYouNoteUrl,omitempty"`
	CreatedAt        string   `dynamodbav:"createdAt"`
	UpdatedAt        string   `dynamodbav:"updatedAt"`
	ClaimedAt        *string  `dynamodbav:"claimedAt,omitempty"`
	GiftReceivedAt   *string  `dynamodbav:"giftReceivedAt,omitempty"`
	DeliveredAt      *string  `dynamodbav:"deliveredAt,omitempty"`
	RejectReason     *string  `dynamodbav:"rejectReason,omitempty"`
}

// NGO is the DynamoDB item in the NGOs table.
type NGO struct {
	NGOID        string `dynamodbav:"ngoId"`
	Name         string `dynamodbav:"name"`
	City         string `dynamodbav:"city"`
	ContactEmail string `dynamodbav:"contactEmail"`
	Address      string `dynamodbav:"address"`
	CreatedAt    string `dynamodbav:"createdAt"`
	UpdatedAt    string `dynamodbav:"updatedAt,omitempty"`
}

// Donor is the DynamoDB item in the Donors table.
type Donor struct {
	DonorID   string `dynamodbav:"donorId"`
	Name      string `dynamodbav:"name"`
	Email     string `dynamodbav:"email"`
	CreatedAt string `dynamodbav:"createdAt"`
}

// Domain errors. Handlers map them to HTTP status codes.
var (
	ErrNotFound  = errors.New("not found")
	ErrForbidden = errors.New("forbidden")
	// ErrConflict means the wish is not in the state the request needs, including a lost race.
	ErrConflict = errors.New("conflict")
	// ErrNoteNotReady means the redacted thank-you note is not in the public bucket yet.
	// Nothing changed; the caller can retry later.
	ErrNoteNotReady = errors.New("thank-you note not ready")
)

// ValidationError is bad input (HTTP 400).
type ValidationError struct {
	Field   string
	Message string
}

func (e *ValidationError) Error() string {
	return fmt.Sprintf("invalid %s: %s", e.Field, e.Message)
}

// Invalid returns a *ValidationError.
func Invalid(field, message string) error {
	return &ValidationError{Field: field, Message: message}
}

// StateError is a conflict with a message safe to show the caller. errors.Is(err, ErrConflict)
// is true for it.
type StateError struct{ Msg string }

func (e *StateError) Error() string        { return e.Msg }
func (e *StateError) Is(target error) bool { return target == ErrConflict }

// NotFoundError is a 404 with a message safe to show the caller. errors.Is(err, ErrNotFound)
// is true for it.
type NotFoundError struct{ Msg string }

func (e *NotFoundError) Error() string        { return e.Msg }
func (e *NotFoundError) Is(target error) bool { return target == ErrNotFound }

// Conflictf returns a *StateError.
func Conflictf(format string, args ...any) error {
	return &StateError{Msg: fmt.Sprintf(format, args...)}
}

// NormalizeCity tidies a city name so the board's exact-match city filter works:
// trimmed, single spaces, and each word capitalized ("  new   delhi" -> "New Delhi").
// Scripts without case, like Devanagari, are only trimmed.
func NormalizeCity(city string) string {
	words := strings.Fields(city)
	for i, w := range words {
		r := []rune(strings.ToLower(w))
		r[0] = unicode.ToUpper(r[0])
		words[i] = string(r)
	}
	return strings.Join(words, " ")
}
