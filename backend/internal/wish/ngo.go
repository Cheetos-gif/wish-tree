package wish

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode"

	"github.com/Cheetos-gif/wish-tree/backend/internal/api"
	"github.com/Cheetos-gif/wish-tree/backend/internal/mail"
)

// NGOListQuery selects one page of an NGO's own wishes. Status is optional.
type NGOListQuery struct {
	NGOID  string
	Status Status
	Limit  int
	Cursor string
}

// ListForNGO returns one page of the NGO's wishes, all statuses including PendingReview.
func (s *Service) ListForNGO(ctx context.Context, q NGOListQuery) (Page, error) {
	if q.Status != "" && !q.Status.Valid() {
		return Page{}, Invalid("status", "must be PendingReview, Open, Claimed, GiftReceived, Delivered or Rejected")
	}
	switch {
	case q.Limit == 0:
		q.Limit = DefaultLimit
	case q.Limit < 1 || q.Limit > MaxLimit:
		return Page{}, Invalid("limit", fmt.Sprintf("must be between 1 and %d", MaxLimit))
	}
	page, err := s.store.ListNGOWishes(ctx, q)
	if err != nil {
		return Page{}, fmt.Errorf("list NGO wishes: %w", err)
	}
	return page, nil
}

// Profile returns the NGO's saved profile.
func (s *Service) Profile(ctx context.Context, ngoID string) (*NGO, error) {
	n, err := s.store.GetNGO(ctx, ngoID)
	if errors.Is(err, ErrNotFound) {
		return nil, &NotFoundError{Msg: "This NGO has no profile yet"}
	}
	if err != nil {
		return nil, fmt.Errorf("get NGO profile: %w", err)
	}
	return n, nil
}

// DropOffJob asks the queue worker to email one Claimed wish's donor the NGO drop-off
// address. It holds ids only: the worker reads the wish, donor and current address itself,
// so no personal data sits in the queue.
type DropOffJob struct {
	NGOID  string `json:"ngoId"`
	WishID string `json:"wishId"`
}

// DropOffQueue hands drop-off emails to the queue worker.
type DropOffQueue interface {
	// Enqueue queues jobs and returns how many were queued, on error too.
	Enqueue(ctx context.Context, jobs []DropOffJob) (int, error)
}

// SaveProfile sets the NGO's name, city and drop-off address. When the address is new or
// changed, one email per Claimed wish is queued for its donor. It returns how many were
// queued; queueing problems are logged and never fail the save.
func (s *Service) SaveProfile(ctx context.Context, ngoID string, in api.NgoProfileInput) (*NGO, int, error) {
	name, err := profileText("name", in.Name, 120, false)
	if err != nil {
		return nil, 0, err
	}
	city, err := profileText("city", in.City, 100, false)
	if err != nil {
		return nil, 0, err
	}
	address, err := profileText("address", in.Address, 500, true)
	if err != nil {
		return nil, 0, err
	}
	oldAddress, known := "", true
	switch old, err := s.store.GetNGO(ctx, ngoID); {
	case err == nil:
		oldAddress = old.Address
	case !errors.Is(err, ErrNotFound):
		known = false // can't tell whether it changed: don't email
		s.log.ErrorContext(ctx, "load NGO before save", "ngoId", ngoID, "err", err)
	}
	n, err := s.store.SaveNGOProfile(ctx, NGO{NGOID: ngoID, Name: name, City: city, Address: address, UpdatedAt: s.timestamp()})
	if err != nil {
		return nil, 0, fmt.Errorf("save NGO profile: %w", err)
	}
	if !known || strings.TrimSpace(oldAddress) == n.Address {
		return n, 0, nil
	}
	return n, s.queueDropOff(ctx, ngoID), nil
}

// queueDropOff queues one drop-off email per Claimed wish of the NGO, every page of them,
// and returns how many were queued. The save never waits on SES.
func (s *Service) queueDropOff(ctx context.Context, ngoID string) int {
	if s.dropOffs == nil {
		s.log.ErrorContext(ctx, "no drop-off queue configured", "ngoId", ngoID)
		return 0
	}
	queued := 0
	q := NGOListQuery{NGOID: ngoID, Status: Claimed, Limit: MaxLimit}
	for {
		page, err := s.store.ListNGOWishes(ctx, q)
		if err != nil {
			s.log.ErrorContext(ctx, "list claimed wishes for drop-off email", "ngoId", ngoID, "err", err)
			return queued
		}
		jobs := make([]DropOffJob, 0, len(page.Wishes))
		for _, w := range page.Wishes {
			if w.DonorID != nil { // claimed before donorId existed: nobody to email
				jobs = append(jobs, DropOffJob{NGOID: ngoID, WishID: w.WishID})
			}
		}
		n, err := s.dropOffs.Enqueue(ctx, jobs)
		queued += n
		if err != nil {
			s.log.ErrorContext(ctx, "queue drop-off emails", "ngoId", ngoID, "queued", queued, "err", err)
			return queued
		}
		if page.NextCursor == "" {
			return queued
		}
		q.Cursor = page.NextCursor
	}
}

// SendDropOff is the queue worker's job: email one donor the NGO's current drop-off
// address. A wish that is gone, no longer Claimed, or has no donor, email or address is
// skipped. Other errors are returned so the queue retries the job.
func (s *Service) SendDropOff(ctx context.Context, job DropOffJob) error {
	w, err := s.store.GetWish(ctx, job.WishID)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("drop-off email: %w", err)
	}
	if w.NGOID != job.NGOID || w.Status != Claimed || w.DonorID == nil {
		return nil
	}
	n, err := s.store.GetNGO(ctx, job.NGOID)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("drop-off email: %w", err)
	}
	if strings.TrimSpace(n.Address) == "" {
		return nil
	}
	donor, err := s.store.GetDonor(ctx, *w.DonorID)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return fmt.Errorf("drop-off email: %w", err)
	}
	if err != nil || donor.Email == "" {
		s.log.ErrorContext(ctx, "no donor email for drop-off update", "wishId", w.WishID)
		return nil
	}
	if err := s.mailer.Send(ctx, mail.DropOffUpdate(mail.DropOffDetails{
		To: donor.Email, DonorName: donor.Name, WishID: w.WishID, WishText: w.WishText,
		NGOName: n.Name, NGOAddress: n.Address, ImageURL: deref(w.RedactedImageURL),
	})); err != nil {
		// No recipient, subject or body in the error: they hold personal data.
		return fmt.Errorf("send drop-off email for wish %s: %w", w.WishID, err)
	}
	return nil
}

// profileText trims v and checks its length. Control characters are rejected, except
// line breaks in multi-line fields such as an address.
func profileText(field, v string, max int, multiline bool) (string, error) {
	t := strings.TrimSpace(v)
	if multiline {
		t = strings.ReplaceAll(t, "\r\n", "\n")
	}
	if t == "" || len([]rune(t)) > max {
		return "", Invalid(field, fmt.Sprintf("must be 1 to %d characters", max))
	}
	for _, r := range t {
		if unicode.IsControl(r) && (!multiline || r != '\n') {
			return "", Invalid(field, "must not contain control characters")
		}
	}
	return t, nil
}
