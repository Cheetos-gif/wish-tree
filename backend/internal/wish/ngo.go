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

// MaxDropOffEmails bounds the donors emailed by one profile save.
const MaxDropOffEmails = 50

// SaveProfile sets the NGO's name, city and drop-off address. When the address is new or
// changed, donors of Claimed wishes are emailed it. It returns how many were emailed;
// email problems are logged and never fail the save.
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
	return n, s.notifyDropOff(ctx, n), nil
}

// notifyDropOff emails the drop-off address to donors of the NGO's Claimed wishes.
func (s *Service) notifyDropOff(ctx context.Context, n *NGO) int {
	page, err := s.store.ListNGOWishes(ctx, NGOListQuery{NGOID: n.NGOID, Status: Claimed, Limit: MaxDropOffEmails})
	if err != nil {
		s.log.ErrorContext(ctx, "list claimed wishes for drop-off email", "ngoId", n.NGOID, "err", err)
		return 0
	}
	if page.NextCursor != "" {
		s.log.WarnContext(ctx, "more claimed wishes than one drop-off email batch", "ngoId", n.NGOID, "limit", MaxDropOffEmails)
	}
	sent := 0
	for i := range page.Wishes {
		w := &page.Wishes[i]
		if w.DonorID == nil {
			continue
		}
		donor, err := s.store.GetDonor(ctx, *w.DonorID)
		if err != nil || donor.Email == "" {
			s.log.ErrorContext(ctx, "no donor email for drop-off update", "wishId", w.WishID, "err", err)
			continue
		}
		if s.trySend(ctx, mail.DropOffUpdate(mail.DropOffDetails{
			To: donor.Email, DonorName: donor.Name, WishID: w.WishID, WishText: w.WishText,
			NGOName: n.Name, NGOAddress: n.Address,
		})) {
			sent++
		}
	}
	return sent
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
