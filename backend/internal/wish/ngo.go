package wish

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode"

	"github.com/Cheetos-gif/wish-tree/backend/internal/api"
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
		return Page{}, Invalid("status", "must be PendingReview, Open, Claimed, GiftReceived or Delivered")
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

// SaveProfile sets the NGO's name, city and drop-off address.
func (s *Service) SaveProfile(ctx context.Context, ngoID string, in api.NgoProfileInput) (*NGO, error) {
	name, err := profileText("name", in.Name, 120, false)
	if err != nil {
		return nil, err
	}
	city, err := profileText("city", in.City, 100, false)
	if err != nil {
		return nil, err
	}
	address, err := profileText("address", in.Address, 500, true)
	if err != nil {
		return nil, err
	}
	n, err := s.store.SaveNGOProfile(ctx, NGO{NGOID: ngoID, Name: name, City: city, Address: address, UpdatedAt: s.timestamp()})
	if err != nil {
		return nil, fmt.Errorf("save NGO profile: %w", err)
	}
	return n, nil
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
