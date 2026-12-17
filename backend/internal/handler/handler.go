// Package handler has one Lambda handler per API route. Each checks the caller's group,
// parses the request, calls the wish service and writes the spec's response shape.
package handler

import (
	"context"
	"crypto/rand"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/aws/aws-lambda-go/events"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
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
	SaveProfile(ctx context.Context, ngoID string, in api.NgoProfileInput) (*wish.NGO, error)
}

// Presigner signs S3 PUT URLs (implemented by *s3.PresignClient).
type Presigner interface {
	PresignPutObject(ctx context.Context, in *s3.PutObjectInput, optFns ...func(*s3.PresignOptions)) (*v4.PresignedHTTPRequest, error)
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

// UploadURLTTL is how long an upload URL stays valid.
const UploadURLTTL = 5 * time.Minute

var extensions = map[api.UploadUrlRequestContentType]string{
	api.Imagejpeg: "jpg",
	api.Imagepng:  "png",
}

// UploadURL (ngo): presigned PUT for one letter photo at letters/{ngoId}/{uploadId}.{ext}.
// The pipeline reads the NGO from the key. The key itself is not returned.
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
	uploadID, err := newUUID()
	if err != nil {
		return a.d.Web.Error(ctx, fmt.Errorf("upload id: %w", err)), nil
	}
	key := fmt.Sprintf("letters/%s/%s.%s", caller.NGOID, uploadID, ext)
	contentType := string(in.ContentType)
	signed, err := a.d.Presigner.PresignPutObject(ctx,
		&s3.PutObjectInput{Bucket: &a.d.LettersBucket, Key: &key, ContentType: &contentType},
		s3.WithPresignExpires(UploadURLTTL))
	if err != nil {
		return a.d.Web.Error(ctx, fmt.Errorf("presign upload: %w", err)), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.UploadUrlResponse{Data: api.UploadUrl{
		UploadId:  uploadID,
		UploadUrl: signed.URL,
		Method:    api.PUT,
		Headers:   map[string]string{"Content-Type": contentType},
		ExpiresIn: int(UploadURLTTL.Seconds()),
	}}), nil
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
	n, err := a.d.Wishes.SaveProfile(ctx, caller.NGOID, in)
	if err != nil {
		return a.d.Web.Error(ctx, err), nil
	}
	return a.d.Web.JSON(http.StatusOK, api.NgoProfileResponse{Data: n.Profile()}), nil
}
