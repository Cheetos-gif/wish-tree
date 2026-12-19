// Package handler has one Lambda handler per API route. Each checks the caller's group,
// parses the request, calls the wish service and writes the spec's response shape.
package handler

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"github.com/Cheetos-gif/wish-tree/backend/internal/api"
	"github.com/Cheetos-gif/wish-tree/backend/internal/auth"
	"github.com/Cheetos-gif/wish-tree/backend/internal/web"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// Request and Response are the API Gateway proxy types.
type (
	Request  = events.APIGatewayProxyRequest
	Response = events.APIGatewayProxyResponse
)

// Wishes is the business logic the handlers call (implemented by *wish.Service).
type Wishes interface {
	List(ctx context.Context, q wish.ListQuery) (wish.Page, error)
	Get(ctx context.Context, wishID string) (*wish.Wish, error)
	Claim(ctx context.Context, wishID string, donor wish.DonorIdentity) (wish.ClaimResult, error)
	Review(ctx context.Context, wishID, ngoID string, in api.ReviewWishRequest) (*wish.Wish, error)
	Approve(ctx context.Context, wishID, ngoID string) (*wish.Wish, error)
	UpdateStatus(ctx context.Context, wishID, ngoID string, to wish.Status, notePath *string) (wish.StatusResult, error)
	ListForNGO(ctx context.Context, q wish.NGOListQuery) (wish.Page, error)
	Profile(ctx context.Context, ngoID string) (*wish.NGO, error)
	SaveProfile(ctx context.Context, ngoID string, in api.NgoProfileInput) (*wish.NGO, int, error)
	SendDropOff(ctx context.Context, job wish.DropOffJob) error
	Reject(ctx context.Context, wishID, ngoID string, reason api.RejectReason) (*wish.Wish, error)
	NGOWish(ctx context.Context, wishID, ngoID string) (*wish.Wish, string, error)
	CheckThankYouUpload(ctx context.Context, wishID, ngoID string) error
	MyWishes(ctx context.Context, q wish.DonorListQuery) (wish.Page, error)
	MyWish(ctx context.Context, wishID, donorID string) (*wish.Wish, *wish.NGO, error)
	PushConfig() (bool, string)
	SavePushSubscription(ctx context.Context, u wish.PushUser, in api.PushSubscriptionInput) (*wish.PushSubscription, error)
	DeletePushSubscription(ctx context.Context, userID, subscriptionID string) error
	SendTestPush(ctx context.Context, userID string) error
	DeliverPush(ctx context.Context, ev wish.PushEvent) error
}

// Presigner signs S3 POST forms (implemented by *s3.PresignClient).
type Presigner interface {
	PresignPostObject(ctx context.Context, in *s3.PutObjectInput, optFns ...func(*s3.PresignPostOptions)) (*s3.PresignedPostRequest, error)
}

// Deps are the handlers' dependencies.
type Deps struct {
	Wishes        Wishes
	Presigner     Presigner
	LettersBucket string
	Web           web.Responder
	Now           func() time.Time // defaults to time.Now
}

// API holds the handlers.
type API struct{ d Deps }

// New returns the handlers.
func New(d Deps) *API {
	if d.Now == nil {
		d.Now = time.Now
	}
	return &API{d: d}
}

var wishIDRE = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func wishID(req Request) (string, error) {
	id := req.PathParameters["wishId"]
	if !wishIDRE.MatchString(id) {
		return "", wish.Invalid("wishId", "must be 1-64 letters, digits, _ or -")
	}
	return id, nil
}

// Health is the liveness check.
func (a *API) Health(context.Context, Request) (Response, error) {
	return a.d.Web.JSON(http.StatusOK, api.Health{Status: api.Ok, Service: "wish-tree", Time: a.d.Now().UTC()}), nil
}

// UploadURLTTL is how long an upload form stays valid.
const UploadURLTTL = 5 * time.Minute

// MaxUploadBytes is the largest photo S3 accepts through the form (10 MB).
const MaxUploadBytes = 10 << 20

var extensions = map[api.UploadUrlRequestContentType]string{
	api.Imagejpeg: "jpg",
	api.Imagepng:  "png",
}

// UploadURL (ngo): a presigned POST form for one photo in the private bucket.
//   - letter: letters/{ngoId}/{uploadId}.{ext}. The pipeline reads the NGO from the key.
//   - thankYou: thank-you/{ngoId}/{wishId}/{uploadId}.{ext}. The pipeline writes the
//     redacted copy to thank-you/{wishId}/{uploadId}.{ext} in the public bucket.
//
// The policy pins the key, the content type and the size. Original keys are not returned.
func (a *API) UploadURL(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.NGO)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	var in api.UploadUrlRequest
	if err := web.DecodeJSON(req, &in); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	ext, ok := extensions[in.ContentType]
	if !ok {
		return a.d.Web.Error(ctx, wish.Invalid("contentType", "must be image/jpeg or image/png")), nil
	}
	purpose := api.Letter
	if in.Purpose != nil {
		purpose = *in.Purpose
	}
	uploadID, err := newUUID()
	if err != nil {
		return a.d.Web.Error(ctx, fmt.Errorf("upload id: %w", err)), nil
	}
	var key, notePath string
	switch purpose {
	case api.Letter:
		if in.WishId != nil {
			return a.d.Web.Error(ctx, wish.Invalid("wishId", "only allowed with purpose thankYou")), nil
		}
		key = fmt.Sprintf("letters/%s/%s.%s", caller.NGOID, uploadID, ext)
	case api.ThankYou:
		if in.WishId == nil || !wishIDRE.MatchString(*in.WishId) {
			return a.d.Web.Error(ctx, wish.Invalid("wishId", "required with purpose thankYou")), nil
		}
		if err := a.d.Wishes.CheckThankYouUpload(ctx, *in.WishId, caller.NGOID); err != nil {
			return a.d.Web.Error(ctx, err), nil
		}
		key = fmt.Sprintf("thank-you/%s/%s/%s.%s", caller.NGOID, *in.WishId, uploadID, ext)
		notePath = fmt.Sprintf("thank-you/%s/%s.%s", *in.WishId, uploadID, ext)
	default:
		return a.d.Web.Error(ctx, wish.Invalid("purpose", "must be letter or thankYou")), nil
	}
	contentType := string(in.ContentType)
	form, err := a.d.Presigner.PresignPostObject(ctx,
		&s3.PutObjectInput{Bucket: &a.d.LettersBucket, Key: &key},
		func(o *s3.PresignPostOptions) {
			o.Expires = UploadURLTTL
			o.Conditions = []any{
				[]any{"content-length-range", 1, MaxUploadBytes},
				map[string]string{"Content-Type": contentType},
			}
		})
	if err != nil {
		return a.d.Web.Error(ctx, fmt.Errorf("presign upload: %w", err)), nil
	}
	fields := make(map[string]string, len(form.Values)+1)
	for k, v := range form.Values {
		fields[k] = v
	}
	fields["Content-Type"] = contentType // signed by the policy above, so S3 checks it
	out := api.UploadUrl{
		UploadId:  uploadID,
		UploadUrl: form.URL,
		Method:    api.POST,
		Fields:    fields,
		MaxBytes:  MaxUploadBytes,
		ExpiresIn: int(UploadURLTTL.Seconds()),
	}
	if notePath != "" {
		out.ThankYouNotePath = &notePath
	}
	return a.d.Web.JSON(http.StatusOK, api.UploadUrlResponse{Data: out}), nil
}

func newUUID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40 // version 4
	b[8] = (b[8] & 0x3f) | 0x80 // RFC 4122 variant
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:]), nil
}

func parsePrice(q map[string]string, name string) (*float64, error) {
	raw, ok := q[name]
	if !ok || raw == "" {
		return nil, nil
	}
	v, err := strconv.ParseFloat(raw, 64)
	if err != nil || v < 0 {
		return nil, wish.Invalid(name, "must be a number >= 0")
	}
	return &v, nil
}

func parseLimit(q map[string]string) (int, error) {
	raw := q["limit"]
	if raw == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 {
		return 0, wish.Invalid("limit", fmt.Sprintf("must be between 1 and %d", wish.MaxLimit))
	}
	return n, nil
}

func pageMeta(next string) api.PageMeta {
	m := api.PageMeta{HasNext: next != ""}
	if next != "" {
		m.NextCursor = &next
	}
	return m
}

// ListWishes (public): the wish board.
func (a *API) ListWishes(ctx context.Context, req Request) (Response, error) {
	q := req.QueryStringParameters
	lq := wish.ListQuery{Status: wish.Status(q["status"]), City: q["city"], Cursor: q["cursor"]}
	if len(lq.City) > 100 {
		return a.d.Web.Error(ctx, wish.Invalid("city", "must be at most 100 characters")), nil
	}
	var err error
	if lq.MinPrice, err = parsePrice(q, "minPrice"); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	if lq.MaxPrice, err = parsePrice(q, "maxPrice"); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	if lq.Limit, err = parseLimit(q); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	page, err := a.d.Wishes.List(ctx, lq)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	out := api.WishPage{Data: make([]api.PublicWish, 0, len(page.Wishes)), Meta: pageMeta(page.NextCursor)}
	for i := range page.Wishes {
		out.Data = append(out.Data, page.Wishes[i].Public())
	}
	return a.d.Web.JSON(http.StatusOK, out), nil
}

// GetWish (public): one wish.
func (a *API) GetWish(ctx context.Context, req Request) (Response, error) {
	id, err := wishID(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	w, err := a.d.Wishes.Get(ctx, id)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.PublicWishResponse{Data: w.Public()}), nil
}

// ClaimWish (donor): atomic Open -> Claimed, then the drop-off email.
func (a *API) ClaimWish(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.Donor)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	id, err := wishID(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	res, err := a.d.Wishes.Claim(ctx, id, wish.DonorIdentity{ID: caller.Sub, Email: caller.Email, Name: caller.Name})
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	out := api.ClaimResult{Wish: res.Wish.Public(), EmailSent: res.EmailSent, DropOffAvailable: res.NGO != nil}
	if res.NGO != nil {
		out.DropOff = &api.DropOff{NgoName: res.NGO.Name, City: res.NGO.City, Address: res.NGO.Address}
	}
	if res.Notice != "" {
		out.Notice = &res.Notice
	}
	return a.d.Web.JSON(http.StatusOK, api.ClaimWishResponse{Data: out}), nil
}

// ReviewWish (ngo, owner): edit a PendingReview wish.
func (a *API) ReviewWish(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.NGO)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	id, err := wishID(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	var in api.ReviewWishRequest
	if err := web.DecodeJSON(req, &in); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	w, err := a.d.Wishes.Review(ctx, id, caller.NGOID, in)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.NgoWishResponse{Data: w.ForNGO()}), nil
}

// ApproveWish (ngo, owner): PendingReview -> Open.
func (a *API) ApproveWish(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.NGO)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	id, err := wishID(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	w, err := a.d.Wishes.Approve(ctx, id, caller.NGOID)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.NgoWishResponse{Data: w.ForNGO()}), nil
}

// UpdateStatus (ngo, owner): Claimed -> GiftReceived -> Delivered.
func (a *API) UpdateStatus(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.NGO)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	id, err := wishID(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	var in api.UpdateStatusRequest
	if err := web.DecodeJSON(req, &in); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	if !in.Status.Valid() {
		return a.d.Web.Error(ctx, wish.Invalid("status", "must be GiftReceived or Delivered")), nil
	}
	res, err := a.d.Wishes.UpdateStatus(ctx, id, caller.NGOID, wish.Status(in.Status), in.ThankYouNotePath)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.UpdateStatusResponse{Data: api.StatusResult{
		Wish: res.Wish.ForNGO(), EmailSent: res.EmailSent,
	}}), nil
}

// ListNGOWishes (ngo): the caller's NGO wishes, optionally in one status.
func (a *API) ListNGOWishes(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.NGO)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	q := req.QueryStringParameters
	lq := wish.NGOListQuery{NGOID: caller.NGOID, Status: wish.Status(q["status"]), Cursor: q["cursor"]}
	if lq.Limit, err = parseLimit(q); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	page, err := a.d.Wishes.ListForNGO(ctx, lq)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	out := api.NgoWishPage{Data: make([]api.NgoWish, 0, len(page.Wishes)), Meta: pageMeta(page.NextCursor)}
	for i := range page.Wishes {
		out.Data = append(out.Data, page.Wishes[i].ForNGO())
	}
	return a.d.Web.JSON(http.StatusOK, out), nil
}

// GetNGOProfile (ngo): the caller's NGO profile.
func (a *API) GetNGOProfile(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.NGO)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	n, err := a.d.Wishes.Profile(ctx, caller.NGOID)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.NgoProfileResponse{Data: n.Profile()}), nil
}

// PutNGOProfile (ngo): set the caller's NGO name, city and drop-off address.
func (a *API) PutNGOProfile(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.NGO)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	var in api.NgoProfileInput
	if err := web.DecodeJSON(req, &in); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	n, notified, err := a.d.Wishes.SaveProfile(ctx, caller.NGOID, in)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.NgoProfileSaveResponse{Data: n.Profile(), NotifiedDonors: notified}), nil
}

// SendDropOffEmails is the drop-off queue worker, not an API route. A message that fails
// is reported back, so SQS retries it and, after a few tries, moves it to the dead-letter
// queue.
func (a *API) SendDropOffEmails(ctx context.Context, ev events.SQSEvent) (events.SQSEventResponse, error) {
	var out events.SQSEventResponse
	for _, m := range ev.Records {
		var job wish.DropOffJob
		err := json.Unmarshal([]byte(m.Body), &job)
		if err == nil {
			err = a.d.Wishes.SendDropOff(ctx, job)
		}
		if err != nil {
			slog.ErrorContext(ctx, "drop-off email job failed", "messageId", m.MessageId, "err", err)
			out.BatchItemFailures = append(out.BatchItemFailures, events.SQSBatchItemFailure{ItemIdentifier: m.MessageId})
		}
	}
	return out, nil
}

// RejectWish (ngo, owner): PendingReview -> Rejected, and the original letter is deleted.
func (a *API) RejectWish(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.NGO)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	id, err := wishID(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	var in api.RejectWishRequest
	if err := web.DecodeJSON(req, &in); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	w, err := a.d.Wishes.Reject(ctx, id, caller.NGOID, in.Reason)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.NgoWishResponse{Data: w.ForNGO()}), nil
}

// GetNGOWish (ngo, owner): one wish in any status, with a short-lived original letter URL.
func (a *API) GetNGOWish(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.NGO)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	id, err := wishID(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	w, letterURL, err := a.d.Wishes.NGOWish(ctx, id, caller.NGOID)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	out := w.ForNGO()
	if letterURL != "" {
		out.OriginalLetterUrl = &letterURL
	}
	res := a.d.Web.JSON(http.StatusOK, api.NgoWishResponse{Data: out})
	res.Headers["Cache-Control"] = "no-store" // the letter URL must not be cached
	return res, nil
}

// ListMyWishes (donor): the wishes the caller claimed, newest first.
func (a *API) ListMyWishes(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.Donor)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	q := req.QueryStringParameters
	lq := wish.DonorListQuery{DonorID: caller.Sub, Cursor: q["cursor"]}
	if lq.Limit, err = parseLimit(q); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	page, err := a.d.Wishes.MyWishes(ctx, lq)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	out := api.DonorWishPage{Data: make([]api.DonorWish, 0, len(page.Wishes)), Meta: pageMeta(page.NextCursor)}
	for i := range page.Wishes {
		out.Data = append(out.Data, page.Wishes[i].ForDonor(nil))
	}
	return a.d.Web.JSON(http.StatusOK, out), nil
}

// GetMyWish (donor): one claimed wish with progress and the drop-off address.
func (a *API) GetMyWish(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.Require(req, auth.Donor)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	id, err := wishID(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	w, ngo, err := a.d.Wishes.MyWish(ctx, id, caller.Sub)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.DonorWishResponse{Data: w.ForDonor(ngo)}), nil
}

// GetPushConfig (public): whether push is on, and the VAPID public key the browser needs.
func (a *API) GetPushConfig(context.Context, Request) (Response, error) {
	on, key := a.d.Wishes.PushConfig()
	out := api.PushConfig{Enabled: on}
	if on {
		out.PublicKey = &key
	}
	return a.d.Web.JSON(http.StatusOK, api.PushConfigResponse{Data: out}), nil
}

// pushUser is the caller as NGO staff (with a linked NGO) or a donor.
func pushUser(req Request) (wish.PushUser, error) {
	caller, err := auth.FromRequest(req)
	if err != nil {
		return wish.PushUser{}, err
	}
	u := wish.PushUser{ID: caller.Sub, Donor: caller.In(auth.Donor)}
	if caller.In(auth.NGO) {
		if _, err := auth.Require(req, auth.NGO); err != nil {
			return wish.PushUser{}, err
		}
		u.NGO, u.NGOID = true, caller.NGOID
	}
	if !u.NGO && !u.Donor {
		return wish.PushUser{}, auth.ErrWrongGroup
	}
	return u, nil
}

// SavePushSubscription (ngo or donor): turns on notifications for this browser.
func (a *API) SavePushSubscription(ctx context.Context, req Request) (Response, error) {
	u, err := pushUser(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	var in api.PushSubscriptionInput
	if err := web.DecodeJSON(req, &in); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	sub, err := a.d.Wishes.SavePushSubscription(ctx, u, in)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.PushSubscriptionResponse{Data: api.PushSubscription{
		SubscriptionId: sub.SubscriptionID, Kinds: sub.Kinds, Language: api.PushLanguage(sub.Language),
	}}), nil
}

var subscriptionIDRE = regexp.MustCompile(`^[a-f0-9]{32}$`)

// DeletePushSubscription (signed in): turns off notifications for one of the caller's browsers.
func (a *API) DeletePushSubscription(ctx context.Context, req Request) (Response, error) {
	caller, err := auth.FromRequest(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	id := req.PathParameters["subscriptionId"]
	if !subscriptionIDRE.MatchString(id) {
		return a.d.Web.Error(ctx, wish.Invalid("subscriptionId", "must be 32 lowercase hex digits")), nil
	}
	if err := a.d.Wishes.DeletePushSubscription(ctx, caller.Sub, id); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.NoContent(http.StatusNoContent), nil
}

// SendTestPush (ngo or donor): sends a test notification to every device of the caller.
func (a *API) SendTestPush(ctx context.Context, req Request) (Response, error) {
	u, err := pushUser(req)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	if err := a.d.Wishes.SendTestPush(ctx, u.ID); err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.NoContent(http.StatusNoContent), nil
}

// SendPushNotifications is the push queue worker, not an API route. Failed messages are
// reported back so SQS retries them, then moves them to the dead-letter queue.
func (a *API) SendPushNotifications(ctx context.Context, ev events.SQSEvent) (events.SQSEventResponse, error) {
	var out events.SQSEventResponse
	for _, m := range ev.Records {
		var pe wish.PushEvent
		err := json.Unmarshal([]byte(m.Body), &pe)
		if err == nil {
			err = a.d.Wishes.DeliverPush(ctx, pe)
		}
		if err != nil {
			slog.ErrorContext(ctx, "push notification job failed", "messageId", m.MessageId, "err", err)
			out.BatchItemFailures = append(out.BatchItemFailures, events.SQSBatchItemFailure{ItemIdentifier: m.MessageId})
		}
	}
	return out, nil
}
