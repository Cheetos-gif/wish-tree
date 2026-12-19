package wish

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"time"

	"github.com/Cheetos-gif/wish-tree/backend/internal/api"
	"github.com/Cheetos-gif/wish-tree/backend/internal/mail"
)

// Attribute names used in updates.
const (
	attrDonorID        = "donorId"
	attrClaimedAt      = "claimedAt"
	attrGiftReceivedAt = "giftReceivedAt"
	attrDeliveredAt    = "deliveredAt"
	attrThankYouNote   = "thankYouNoteUrl"
	attrRejectReason   = "rejectReason"
	attrRedactedImage  = "redactedImageUrl"
)

// Update is one conditional write: it only applies while the wish is in From (and, when
// OwnerNGOID is set, still belongs to that NGO). Otherwise the store returns ErrConflict.
type Update struct {
	WishID     string
	From       Status
	To         Status // empty: keep the status
	OwnerNGOID string // empty: no ownership condition
	UpdatedAt  string // ISO 8601, written to updatedAt
	Set        map[string]any
	Remove     []string // attribute names to delete
}

// ListQuery selects one page of the public board.
type ListQuery struct {
	Status   Status
	City     string
	MinPrice *float64
	MaxPrice *float64
	Limit    int
	Cursor   string
}

// Page is one page of wishes. NextCursor is empty on the last page.
type Page struct {
	Wishes     []Wish
	NextCursor string
}

// Store is the data access the service needs.
type Store interface {
	GetWish(ctx context.Context, wishID string) (*Wish, error)
	ListWishes(ctx context.Context, q ListQuery) (Page, error)
	UpdateWish(ctx context.Context, u Update) (*Wish, error)
	GetNGO(ctx context.Context, ngoID string) (*NGO, error)
	SaveNGOProfile(ctx context.Context, n NGO) (*NGO, error)
	ListNGOWishes(ctx context.Context, q NGOListQuery) (Page, error)
	ListDonorWishes(ctx context.Context, q DonorListQuery) (Page, error)
	GetDonor(ctx context.Context, donorID string) (*Donor, error)
	// CreateDonor fails with ErrConflict if the donor already exists.
	CreateDonor(ctx context.Context, d Donor) error
}

// Mailer sends one email.
type Mailer interface {
	Send(ctx context.Context, m mail.Message) error
}

// Objects reaches the redacted (public, CloudFront) bucket.
type Objects interface {
	Exists(ctx context.Context, key string) (bool, error)
	// Delete removes key. Deleting a missing key is not an error.
	Delete(ctx context.Context, key string) error
}

// Letters reaches the original letter photos in the private bucket.
type Letters interface {
	// URL returns a short-lived presigned GET URL for key.
	URL(ctx context.Context, key string) (string, error)
	// Delete removes key. Deleting a missing key is not an error.
	Delete(ctx context.Context, key string) error
}

// Service implements the wish use cases.
type Service struct {
	store    Store
	mailer   Mailer
	notes    Objects
	letters  Letters
	dropOffs DropOffQueue
	push     Push
	cdnURL   string
	now      func() time.Time
	log      *slog.Logger
}

// Option configures a Service.
type Option func(*Service)

// WithClock overrides time.Now (tests).
func WithClock(now func() time.Time) Option { return func(s *Service) { s.now = now } }

// WithLogger sets the logger.
func WithLogger(l *slog.Logger) Option { return func(s *Service) { s.log = l } }

// WithLetters gives access to the original letters (review screen, deleting rejected ones).
func WithLetters(l Letters) Option { return func(s *Service) { s.letters = l } }

// WithDropOffQueue sets where drop-off address emails are queued when an NGO saves a new
// address.
func WithDropOffQueue(q DropOffQueue) Option { return func(s *Service) { s.dropOffs = q } }

// NewService wires a Service. cdnURL is the CloudFront base URL of the redacted bucket.
func NewService(store Store, mailer Mailer, notes Objects, cdnURL string, opts ...Option) *Service {
	s := &Service{
		store:  store,
		mailer: mailer,
		notes:  notes,
		cdnURL: strings.TrimRight(cdnURL, "/"),
		now:    time.Now,
		log:    slog.Default(),
	}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

func (s *Service) timestamp() string { return s.now().UTC().Format(time.RFC3339Nano) }

// Board defaults and limits.
const (
	DefaultLimit = 20
	MaxLimit     = 50
)

// List returns one page of the public board. PendingReview is never public.
func (s *Service) List(ctx context.Context, q ListQuery) (Page, error) {
	if q.Status == "" {
		q.Status = Open
	}
	q.City = NormalizeCity(q.City)
	if !IsPublic(q.Status) {
		return Page{}, Invalid("status", "must be Open, Claimed, GiftReceived or Delivered")
	}
	switch {
	case q.Limit == 0:
		q.Limit = DefaultLimit
	case q.Limit < 1 || q.Limit > MaxLimit:
		return Page{}, Invalid("limit", fmt.Sprintf("must be between 1 and %d", MaxLimit))
	}
	if q.MinPrice != nil && q.MaxPrice != nil && *q.MinPrice > *q.MaxPrice {
		return Page{}, Invalid("minPrice", "must be <= maxPrice")
	}
	page, err := s.store.ListWishes(ctx, q)
	if err != nil {
		return Page{}, fmt.Errorf("list wishes: %w", err)
	}
	return page, nil
}

// Get returns one public wish. Wishes in review or rejected look like they don't exist.
func (s *Service) Get(ctx context.Context, wishID string) (*Wish, error) {
	w, err := s.store.GetWish(ctx, wishID)
	if err != nil {
		return nil, fmt.Errorf("get wish %s: %w", wishID, err)
	}
	if !IsPublic(w.Status) {
		return nil, fmt.Errorf("get wish %s: %w", wishID, ErrNotFound)
	}
	return w, nil
}

// DonorIdentity is the signed-in donor, from the token claims.
type DonorIdentity struct {
	ID    string
	Email string
	Name  string
}

// ClaimResult is the outcome of a claim. NGO is nil when the NGO has no usable drop-off
// address yet; Notice then tells the donor what happens next.
type ClaimResult struct {
	Wish      *Wish
	NGO       *NGO
	EmailSent bool
	Notice    string
}

// NoDropOffNotice is shown when a wish is claimed before its NGO saved a drop-off address.
const NoDropOffNotice = "Your claim is saved, but this NGO hasn't added its drop-off address yet. " +
	"Please hold on to the gift until the NGO shares it."

// Claim moves Open -> Claimed with a conditional write, so only one donor can win.
// Then it emails the donor the NGO drop-off address. An email failure does not undo the claim.
func (s *Service) Claim(ctx context.Context, wishID string, donor DonorIdentity) (ClaimResult, error) {
	now := s.timestamp()
	w, err := s.store.UpdateWish(ctx, Update{
		WishID:    wishID,
		From:      Open,
		To:        Claimed,
		UpdatedAt: now,
		Set:       map[string]any{attrDonorID: donor.ID, attrClaimedAt: now},
	})
	if errors.Is(err, ErrConflict) {
		current, getErr := s.store.GetWish(ctx, wishID)
		if errors.Is(getErr, ErrNotFound) || (getErr == nil && !IsPublic(current.Status)) {
			return ClaimResult{}, fmt.Errorf("claim wish %s: %w", wishID, ErrNotFound)
		}
		if getErr != nil {
			return ClaimResult{}, fmt.Errorf("claim wish %s: reload: %w", wishID, getErr)
		}
		return ClaimResult{}, fmt.Errorf("claim wish %s: %w", wishID, Conflictf("this wish is already %s", current.Status))
	}
	if err != nil {
		return ClaimResult{}, fmt.Errorf("claim wish %s: %w", wishID, err)
	}
	s.notifyPush(ctx, PushEvent{Kind: api.PushKindWishClaimed, NGOID: w.NGOID, WishID: w.WishID})

	result := ClaimResult{Wish: w}
	profile, err := s.ensureDonor(ctx, donor)
	if err != nil {
		s.log.ErrorContext(ctx, "load donor after claim", "wishId", wishID, "err", err)
	}
	ngo, err := s.store.GetNGO(ctx, w.NGOID)
	switch {
	case errors.Is(err, ErrNotFound):
		s.log.WarnContext(ctx, "claimed wish has no NGO profile", "wishId", wishID, "ngoId", w.NGOID)
	case err != nil:
		s.log.ErrorContext(ctx, "load NGO after claim", "wishId", wishID, "ngoId", w.NGOID, "err", err)
	}
	if ngo == nil || strings.TrimSpace(ngo.Address) == "" {
		result.Notice = NoDropOffNotice
		return result, nil
	}
	result.NGO = ngo
	if profile != nil && profile.Email != "" {
		result.EmailSent = s.trySend(ctx, mail.ClaimConfirmation(mail.ClaimDetails{
			To:         profile.Email,
			DonorName:  profile.Name,
			WishID:     w.WishID,
			WishText:   w.WishText,
			GiftIdea:   deref(w.GiftIdea),
			NGOName:    ngo.Name,
			NGOAddress: ngo.Address,
			ImageURL:   deref(w.RedactedImageURL),
		}))
	}
	return result, nil
}

// ensureDonor returns the donor profile, creating it from the token claims on first claim.
func (s *Service) ensureDonor(ctx context.Context, id DonorIdentity) (*Donor, error) {
	d, err := s.store.GetDonor(ctx, id.ID)
	if err == nil {
		return d, nil
	}
	if !errors.Is(err, ErrNotFound) {
		return nil, fmt.Errorf("get donor: %w", err)
	}
	if id.Email == "" {
		return nil, nil
	}
	name := id.Name
	if name == "" {
		name = id.Email
	}
	d = &Donor{DonorID: id.ID, Name: name, Email: id.Email, CreatedAt: s.timestamp()}
	switch err := s.store.CreateDonor(ctx, *d); {
	case err == nil:
		return d, nil
	case errors.Is(err, ErrConflict): // created concurrently
		return s.store.GetDonor(ctx, id.ID)
	default:
		return nil, fmt.Errorf("create donor: %w", err)
	}
}

// loadOwned loads a wish and checks the NGO owns it.
func (s *Service) loadOwned(ctx context.Context, wishID, ngoID string) (*Wish, error) {
	w, err := s.store.GetWish(ctx, wishID)
	if err != nil {
		return nil, err
	}
	if w.NGOID != ngoID {
		return nil, fmt.Errorf("wish %s belongs to another NGO: %w", wishID, ErrForbidden)
	}
	return w, nil
}

// Review edits the extracted fields of a PendingReview wish the NGO owns.
func (s *Service) Review(ctx context.Context, wishID, ngoID string, in api.ReviewWishRequest) (*Wish, error) {
	set, err := reviewChanges(in)
	if err != nil {
		return nil, err
	}
	w, err := s.loadOwned(ctx, wishID, ngoID)
	if err != nil {
		return nil, fmt.Errorf("review wish: %w", err)
	}
	if w.Status != PendingReview {
		return nil, fmt.Errorf("review wish %s: %w", wishID, Conflictf("only wishes in PendingReview can be edited; this one is %s", w.Status))
	}
	updated, err := s.store.UpdateWish(ctx, Update{WishID: wishID, From: PendingReview, OwnerNGOID: ngoID, UpdatedAt: s.timestamp(), Set: set})
	if err != nil {
		return nil, fmt.Errorf("review wish %s: %w", wishID, err)
	}
	return updated, nil
}

func reviewChanges(in api.ReviewWishRequest) (map[string]any, error) {
	set := map[string]any{}
	text := func(field string, v *string, max int) error {
		if v == nil {
			return nil
		}
		t := strings.TrimSpace(*v)
		if t == "" || len([]rune(t)) > max {
			return Invalid(field, fmt.Sprintf("must be 1 to %d characters", max))
		}
		set[field] = t
		return nil
	}
	if err := text("wishText", in.WishText, 2000); err != nil {
		return nil, err
	}
	if err := text("city", in.City, 100); err != nil {
		return nil, err
	}
	if c, ok := set["city"].(string); ok {
		set["city"] = NormalizeCity(c)
	}
	if err := text("giftIdea", in.GiftIdea, 200); err != nil {
		return nil, err
	}
	if in.ChildAge != nil {
		if *in.ChildAge < 0 || *in.ChildAge > 18 {
			return nil, Invalid("childAge", "must be between 0 and 18")
		}
		set["childAge"] = *in.ChildAge
	}
	if in.GiftPrice != nil {
		if *in.GiftPrice < 0 || *in.GiftPrice > 1_000_000 {
			return nil, Invalid("giftPrice", "must be between 0 and 1000000")
		}
		set["giftPrice"] = *in.GiftPrice
	}
	if len(set) == 0 {
		return nil, Invalid("body", "nothing to update")
	}
	return set, nil
}

// Approve publishes a reviewed wish: PendingReview -> Open.
func (s *Service) Approve(ctx context.Context, wishID, ngoID string) (*Wish, error) {
	w, err := s.loadOwned(ctx, wishID, ngoID)
	if err != nil {
		return nil, fmt.Errorf("approve wish: %w", err)
	}
	if !CanTransition(w.Status, Open) {
		return nil, fmt.Errorf("approve wish %s: %w", wishID, Conflictf("cannot move a wish from %s to Open", w.Status))
	}
	if strings.TrimSpace(w.WishText) == "" || strings.TrimSpace(w.City) == "" {
		return nil, Invalid("wish", "add the wish text and city before approving")
	}
	up := Update{WishID: wishID, From: PendingReview, To: Open, OwnerNGOID: ngoID, UpdatedAt: s.timestamp()}
	// The pipeline writes the city as read from the letter; tidy it for the board filter.
	if city := NormalizeCity(w.City); city != w.City {
		up.Set = map[string]any{"city": city}
	}
	updated, err := s.store.UpdateWish(ctx, up)
	if err != nil {
		return nil, fmt.Errorf("approve wish %s: %w", wishID, err)
	}
	return updated, nil
}

// Reject turns down a letter in review: PendingReview -> Rejected. The original photo and
// the public redacted image are then deleted; a failed delete is logged and does not undo
// the rejection.
func (s *Service) Reject(ctx context.Context, wishID, ngoID string, reason api.RejectReason) (*Wish, error) {
	if !reason.Valid() {
		return nil, Invalid("reason", "must be unreadable, notAWish, unsafe, duplicate or other")
	}
	w, err := s.loadOwned(ctx, wishID, ngoID)
	if err != nil {
		return nil, fmt.Errorf("reject wish: %w", err)
	}
	if !CanTransition(w.Status, Rejected) {
		return nil, fmt.Errorf("reject wish %s: %w", wishID, Conflictf("only wishes in PendingReview can be rejected; this one is %s", w.Status))
	}
	up := Update{
		WishID: wishID, From: PendingReview, To: Rejected, OwnerNGOID: ngoID, UpdatedAt: s.timestamp(),
		Set: map[string]any{attrRejectReason: string(reason)},
	}
	if w.RedactedImageURL != nil {
		up.Remove = []string{attrRedactedImage}
	}
	updated, err := s.store.UpdateWish(ctx, up)
	if err != nil {
		return nil, fmt.Errorf("reject wish %s: %w", wishID, err)
	}
	if key, ok := s.redactedKey(w.RedactedImageURL); ok && s.notes != nil {
		if err := s.notes.Delete(ctx, key); err != nil {
			// The URL is gone from the item, so the key in this log is the only way to clean up.
			s.log.ErrorContext(ctx, "delete rejected redacted image", "wishId", wishID, "key", key, "err", err)
		}
	}
	if s.letters != nil && w.OriginalImageKey != "" {
		if err := s.letters.Delete(ctx, w.OriginalImageKey); err != nil {
			s.log.ErrorContext(ctx, "delete rejected letter", "wishId", wishID, "err", err)
		}
	}
	return updated, nil
}

// redactedKey is the redacted-bucket key behind a CDN URL. URLs on any other host are
// not ours to delete.
func (s *Service) redactedKey(u *string) (string, bool) {
	if u == nil || s.cdnURL == "" {
		return "", false
	}
	key, ok := strings.CutPrefix(*u, s.cdnURL+"/")
	return key, ok && key != ""
}

// NGOWish returns one wish the NGO owns, in any status, with a short-lived URL of the
// original letter for the review screen (empty once the letter is gone or unavailable).
func (s *Service) NGOWish(ctx context.Context, wishID, ngoID string) (*Wish, string, error) {
	w, err := s.loadOwned(ctx, wishID, ngoID)
	if err != nil {
		return nil, "", fmt.Errorf("get NGO wish: %w", err)
	}
	if s.letters == nil || w.Status == Rejected || w.OriginalImageKey == "" {
		return w, "", nil
	}
	url, err := s.letters.URL(ctx, w.OriginalImageKey)
	if err != nil {
		s.log.ErrorContext(ctx, "presign original letter", "wishId", wishID, "err", err)
		return w, "", nil
	}
	return w, url, nil
}

// CheckThankYouUpload checks the NGO may upload a thank-you note for the wish: it owns it
// and the gift is on its way (Claimed or GiftReceived).
func (s *Service) CheckThankYouUpload(ctx context.Context, wishID, ngoID string) error {
	w, err := s.loadOwned(ctx, wishID, ngoID)
	if err != nil {
		return fmt.Errorf("thank-you upload: %w", err)
	}
	if w.Status != Claimed && w.Status != GiftReceived {
		return Conflictf("thank-you notes can be added only to claimed wishes; this one is %s", w.Status)
	}
	return nil
}

// StatusResult is the outcome of an NGO status update. EmailSent is set only on Delivered.
type StatusResult struct {
	Wish      *Wish
	EmailSent *bool
}

var notePathRE = regexp.MustCompile(`^thank-you/([A-Za-z0-9_-]{1,64})/[A-Za-z0-9_-]{1,64}\.(jpg|jpeg|png)$`)

// UpdateStatus records gift progress: Claimed -> GiftReceived -> Delivered.
// On Delivered the donor gets a thank-you email with the redacted note's CloudFront URL.
func (s *Service) UpdateStatus(ctx context.Context, wishID, ngoID string, to Status, notePath *string) (StatusResult, error) {
	if to != GiftReceived && to != Delivered {
		return StatusResult{}, Invalid("status", "must be GiftReceived or Delivered")
	}
	if notePath != nil && to != Delivered {
		return StatusResult{}, Invalid("thankYouNotePath", "only allowed with status Delivered")
	}
	w, err := s.loadOwned(ctx, wishID, ngoID)
	if err != nil {
		return StatusResult{}, fmt.Errorf("update status: %w", err)
	}
	if !CanTransition(w.Status, to) {
		return StatusResult{}, fmt.Errorf("update status %s: %w", wishID, Conflictf("cannot move a wish from %s to %s", w.Status, to))
	}

	now := s.timestamp()
	set := map[string]any{}
	if to == GiftReceived {
		set[attrGiftReceivedAt] = now
	} else {
		set[attrDeliveredAt] = now
		if notePath != nil {
			url, err := s.thankYouNoteURL(ctx, wishID, *notePath)
			if err != nil {
				return StatusResult{}, err
			}
			set[attrThankYouNote] = url
		}
	}
	updated, err := s.store.UpdateWish(ctx, Update{WishID: wishID, From: w.Status, To: to, OwnerNGOID: ngoID, UpdatedAt: now, Set: set})
	if err != nil {
		return StatusResult{}, fmt.Errorf("update status %s: %w", wishID, err)
	}

	if updated.DonorID != nil {
		kind := api.PushKindGiftReceived
		if to == Delivered {
			kind = api.PushKindDelivered
		}
		s.notifyPush(ctx, PushEvent{Kind: kind, UserID: *updated.DonorID, WishID: wishID})
	}

	result := StatusResult{Wish: updated}
	if to == Delivered {
		sent := s.sendThankYou(ctx, updated)
		result.EmailSent = &sent
	}
	return result, nil
}

// thankYouNoteURL checks the note is a redacted image for this wish that exists in the
// redacted bucket, and returns its CloudFront URL. Originals are never linked.
func (s *Service) thankYouNoteURL(ctx context.Context, wishID, path string) (string, error) {
	m := notePathRE.FindStringSubmatch(path)
	if m == nil || m[1] != wishID {
		return "", Invalid("thankYouNotePath", "must be thank-you/"+wishID+"/<name>.jpg|jpeg|png")
	}
	ok, err := s.notes.Exists(ctx, path)
	if err != nil {
		return "", fmt.Errorf("check thank-you note: %w", err)
	}
	if !ok {
		return "", ErrNoteNotReady
	}
	return s.cdnURL + "/" + path, nil
}

func (s *Service) sendThankYou(ctx context.Context, w *Wish) bool {
	if w.DonorID == nil {
		s.log.ErrorContext(ctx, "delivered wish has no donor", "wishId", w.WishID)
		return false
	}
	donor, err := s.store.GetDonor(ctx, *w.DonorID)
	if err != nil || donor.Email == "" {
		s.log.ErrorContext(ctx, "no donor email for thank-you", "wishId", w.WishID, "err", err)
		return false
	}
	return s.trySend(ctx, mail.ThankYou(mail.ThankYouDetails{
		To:              donor.Email,
		DonorName:       donor.Name,
		WishText:        w.WishText,
		ThankYouNoteURL: deref(w.ThankYouNoteURL),
	}))
}

// trySend sends and logs failures. The status change already happened, so it never fails.
func (s *Service) trySend(ctx context.Context, m mail.Message) bool {
	if err := s.mailer.Send(ctx, m); err != nil {
		// No recipient, subject or body in the log: they hold personal data.
		s.log.ErrorContext(ctx, "send email failed", "err", err)
		return false
	}
	return true
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
