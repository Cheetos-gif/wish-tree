package wish

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// DonorListQuery selects one page of the wishes a donor claimed, newest first.
type DonorListQuery struct {
	DonorID string
	Limit   int
	Cursor  string
}

// MyWishes returns one page of the wishes the donor claimed.
func (s *Service) MyWishes(ctx context.Context, q DonorListQuery) (Page, error) {
	switch {
	case q.Limit == 0:
		q.Limit = DefaultLimit
	case q.Limit < 1 || q.Limit > MaxLimit:
		return Page{}, Invalid("limit", fmt.Sprintf("must be between 1 and %d", MaxLimit))
	}
	page, err := s.store.ListDonorWishes(ctx, q)
	if err != nil {
		return Page{}, fmt.Errorf("list donor wishes: %w", err)
	}
	return page, nil
}

// MyWish returns a wish the donor claimed and, when the NGO has saved one, its drop-off
// address. Any other wish looks like it doesn't exist.
func (s *Service) MyWish(ctx context.Context, wishID, donorID string) (*Wish, *NGO, error) {
	w, err := s.store.GetWish(ctx, wishID)
	if err != nil {
		return nil, nil, fmt.Errorf("get my wish %s: %w", wishID, err)
	}
	if w.DonorID == nil || *w.DonorID != donorID {
		return nil, nil, fmt.Errorf("get my wish %s: %w", wishID, ErrNotFound)
	}
	ngo, err := s.store.GetNGO(ctx, w.NGOID)
	switch {
	case errors.Is(err, ErrNotFound):
		return w, nil, nil
	case err != nil:
		s.log.ErrorContext(ctx, "load NGO for donor wish", "wishId", wishID, "err", err)
		return w, nil, nil
	case strings.TrimSpace(ngo.Address) == "":
		return w, nil, nil
	}
	return w, ngo, nil
}
