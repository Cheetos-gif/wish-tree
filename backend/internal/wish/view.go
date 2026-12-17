package wish

import (
	"time"

	"github.com/Cheetos-gif/wish-tree/backend/internal/api"
)

// parseTime reads an ISO 8601 timestamp; a malformed value becomes the zero time.
func parseTime(s string) time.Time {
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}
	}
	return t
}

func parseTimePtr(s *string) *time.Time {
	if s == nil {
		return nil
	}
	t := parseTime(*s)
	return &t
}

// Public is what anyone may see. It is built field by field (an allowlist): no original
// letter key, no donor, nothing private about the child.
func (w *Wish) Public() api.PublicWish {
	return api.PublicWish{
		WishId:           w.WishID,
		Status:           w.Status,
		City:             w.City,
		WishText:         w.WishText,
		ChildAge:         w.ChildAge,
		GiftIdea:         w.GiftIdea,
		GiftPrice:        w.GiftPrice,
		RedactedImageUrl: w.RedactedImageURL,
		CreatedAt:        parseTime(w.CreatedAt),
		UpdatedAt:        parseTime(w.UpdatedAt),
	}
}

// ForNGO is the owning NGO's view. It adds progress fields but still leaves out the
// original letter key and the donor's identity.
func (w *Wish) ForNGO() api.NgoWish {
	claimed := w.DonorID != nil
	return api.NgoWish{
		WishId:           w.WishID,
		NgoId:            w.NGOID,
		Status:           w.Status,
		City:             w.City,
		WishText:         w.WishText,
		ChildAge:         w.ChildAge,
		GiftIdea:         w.GiftIdea,
		GiftPrice:        w.GiftPrice,
		RedactedImageUrl: w.RedactedImageURL,
		ThankYouNoteUrl:  w.ThankYouNoteURL,
		Claimed:          &claimed,
		CreatedAt:        parseTime(w.CreatedAt),
		UpdatedAt:        parseTime(w.UpdatedAt),
		ClaimedAt:        parseTimePtr(w.ClaimedAt),
		GiftReceivedAt:   parseTimePtr(w.GiftReceivedAt),
		DeliveredAt:      parseTimePtr(w.DeliveredAt),
		RejectReason:     (*api.RejectReason)(w.RejectReason),
	}
}

// Profile is the NGO's own view of its profile. The contact email is left out.
func (n *NGO) Profile() api.NgoProfile {
	p := api.NgoProfile{NgoId: n.NGOID, Name: n.Name, City: n.City, Address: n.Address}
	if n.UpdatedAt != "" {
		t := parseTime(n.UpdatedAt)
		p.UpdatedAt = &t
	}
	return p
}

// ForDonor is the claiming donor's view: public fields, progress and the thank-you note.
// ngo adds the drop-off address when it is known.
func (w *Wish) ForDonor(ngo *NGO) api.DonorWish {
	d := api.DonorWish{
		WishId:           w.WishID,
		Status:           w.Status,
		City:             w.City,
		WishText:         w.WishText,
		ChildAge:         w.ChildAge,
		GiftIdea:         w.GiftIdea,
		GiftPrice:        w.GiftPrice,
		RedactedImageUrl: w.RedactedImageURL,
		ThankYouNoteUrl:  w.ThankYouNoteURL,
		CreatedAt:        parseTime(w.CreatedAt),
		UpdatedAt:        parseTime(w.UpdatedAt),
		GiftReceivedAt:   parseTimePtr(w.GiftReceivedAt),
		DeliveredAt:      parseTimePtr(w.DeliveredAt),
	}
	if w.ClaimedAt != nil {
		d.ClaimedAt = parseTime(*w.ClaimedAt)
	}
	if ngo != nil {
		d.DropOff = &api.DropOff{NgoName: ngo.Name, City: ngo.City, Address: ngo.Address}
	}
	return d
}
