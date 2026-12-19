package handler_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"

	"github.com/Cheetos-gif/wish-tree/backend/internal/handler"
	"github.com/Cheetos-gif/wish-tree/backend/internal/mail"
	"github.com/Cheetos-gif/wish-tree/backend/internal/store"
	"github.com/Cheetos-gif/wish-tree/backend/internal/web"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

const (
	ngoA       = "ngo-a"
	ngoB       = "ngo-b"
	donorSub   = "donor-1"
	donorEmail = "donor@example.com"
	cdn        = "https://cdn.example.net"
	// Private values that must never appear in a public response. Not credentials.
	secretKey     = "letters/ngo-a/SECRET-ORIGINAL.jpg" // #nosec G101 -- test fixture
	secretName    = "Riya Sharma"
	secretSchool  = "St. Example Primary" // #nosec G101 -- test fixture
	secretAddress = "12 Hidden Lane"
)

var fixedNow = time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)

type env struct {
	db        *fakeDynamo
	ses       *fakeSES
	s3        *fakeS3
	presigner *fakePresigner
	letters   *fakeLetters
	sqs       *fakeSQS
	api       *handler.API
}

func newEnv(t *testing.T, opts ...wish.Option) *env {
	t.Helper()
	e := &env{
		db:        newFakeDynamo(),
		ses:       &fakeSES{},
		s3:        &fakeS3{keys: map[string]bool{}},
		presigner: &fakePresigner{},
		letters:   &fakeLetters{},
		sqs:       &fakeSQS{},
	}
	svc := wish.NewService(
		store.New(e.db, store.Tables{Wishes: "Wishes", NGOs: "NGOs", Donors: "Donors"}),
		mail.NewSender(e.ses, "wishtree@example.com"),
		store.NewObjects(e.s3, "redacted"),
		cdn+"/",
		append([]wish.Option{
			wish.WithClock(func() time.Time { return fixedNow }),
			wish.WithLetters(store.NewLetters(e.letters, e.letters, "letters-bucket")),
			wish.WithDropOffQueue(store.NewDropOffQueue(e.sqs, "https://sqs.example.com/drop-off")),
		}, opts...)...,
	)
	e.api = handler.New(handler.Deps{
		Wishes:        svc,
		Presigner:     e.presigner,
		LettersBucket: "letters-bucket",
		Web:           web.Responder{AllowOrigin: "http://localhost:5173"},
		Now:           func() time.Time { return fixedNow },
	})
	e.db.put("NGOs", wish.NGO{NGOID: ngoA, Name: "Hope Home", City: "Siliguri", Address: "1 Hill Road, Siliguri", ContactEmail: "hope@example.org"})
	return e
}

// seedWish stores a wish owned by ngoA, plus private attributes the pipeline might add.
func (e *env) seedWish(id string, status wish.Status, mutate ...func(map[string]any)) {
	price := 1200.0
	item := map[string]any{
		"wishId":           id,
		"ngoId":            ngoA,
		"status":           string(status),
		"city":             "Siliguri",
		"wishText":         "I want a red bicycle",
		"giftIdea":         "Bicycle",
		"giftPrice":        price,
		"childAge":         9,
		"originalImageKey": secretKey,
		"redactedImageUrl": cdn + "/redacted/" + id + ".jpg",
		"childName":        secretName,
		"school":           secretSchool,
		"address":          secretAddress,
		"createdAt":        "2026-12-17T10:00:00Z",
		"updatedAt":        "2026-12-17T10:00:00Z",
	}
	for _, m := range mutate {
		m(item)
	}
	e.db.put("Wishes", item)
}

func (e *env) wishStatus(t *testing.T, id string) wish.Status {
	t.Helper()
	var w wish.Wish
	if err := attributevalue.UnmarshalMap(e.db.item("Wishes", id), &w); err != nil {
		t.Fatalf("decode wish: %v", err)
	}
	return w.Status
}

func withDonor(item map[string]any) { item["donorId"] = donorSub }

func claims(sub, groups string, extra ...string) map[string]any {
	c := map[string]any{"sub": sub, "cognito:groups": groups}
	for i := 0; i+1 < len(extra); i += 2 {
		c[extra[i]] = extra[i+1]
	}
	return map[string]any{"claims": c}
}

func ngoReq(ngoID string) events.APIGatewayProxyRequest {
	return events.APIGatewayProxyRequest{RequestContext: events.APIGatewayProxyRequestContext{
		Authorizer: claims("staff-"+ngoID, "ngo", "custom:ngoId", ngoID),
	}}
}

func donorReq() events.APIGatewayProxyRequest {
	return events.APIGatewayProxyRequest{RequestContext: events.APIGatewayProxyRequestContext{
		Authorizer: claims(donorSub, "[donor]", "email", donorEmail, "name", "Asha"),
	}}
}

func anonReq() events.APIGatewayProxyRequest { return events.APIGatewayProxyRequest{} }

func with(req events.APIGatewayProxyRequest, wishID, body string) events.APIGatewayProxyRequest {
	if wishID != "" {
		req.PathParameters = map[string]string{"wishId": wishID}
	}
	req.Body = body
	return req
}

type handlerFunc func(context.Context, events.APIGatewayProxyRequest) (events.APIGatewayProxyResponse, error)

func call(t *testing.T, h handlerFunc, req events.APIGatewayProxyRequest) events.APIGatewayProxyResponse {
	t.Helper()
	res, err := h(context.Background(), req)
	if err != nil {
		t.Fatalf("handler returned error: %v", err)
	}
	return res
}

func errorCode(t *testing.T, res events.APIGatewayProxyResponse) string {
	t.Helper()
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal([]byte(res.Body), &body); err != nil {
		t.Fatalf("decode error body %q: %v", res.Body, err)
	}
	return body.Error.Code
}

func TestGroupEnforcement(t *testing.T) {
	e := newEnv(t)
	e.seedWish("w1", wish.PendingReview)
	tests := []struct {
		name     string
		h        handlerFunc
		req      events.APIGatewayProxyRequest
		wantCode int
	}{
		{"uploadUrl as donor", e.api.UploadURL, with(donorReq(), "", `{"contentType":"image/jpeg"}`), http.StatusForbidden},
		{"claimWish as ngo", e.api.ClaimWish, with(ngoReq(ngoA), "w1", ""), http.StatusForbidden},
		{"reviewWish as donor", e.api.ReviewWish, with(donorReq(), "w1", `{"city":"Delhi"}`), http.StatusForbidden},
		{"approveWish as donor", e.api.ApproveWish, with(donorReq(), "w1", ""), http.StatusForbidden},
		{"updateStatus as donor", e.api.UpdateStatus, with(donorReq(), "w1", `{"status":"Delivered"}`), http.StatusForbidden},
		{"approveWish with no group", e.api.ApproveWish, with(events.APIGatewayProxyRequest{RequestContext: events.APIGatewayProxyRequestContext{Authorizer: claims("u1", "")}}, "w1", ""), http.StatusForbidden},
		{"claimWish without token", e.api.ClaimWish, with(anonReq(), "w1", ""), http.StatusUnauthorized},
		{"uploadUrl without token", e.api.UploadURL, with(anonReq(), "", `{"contentType":"image/jpeg"}`), http.StatusUnauthorized},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res := call(t, tt.h, tt.req)
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
		})
	}
	if got := e.wishStatus(t, "w1"); got != wish.PendingReview {
		t.Errorf("wish changed to %s by a rejected request", got)
	}
}

func TestClaimWish(t *testing.T) {
	tests := []struct {
		name       string
		seed       func(*env)
		wishID     string
		wantCode   int
		wantStatus wish.Status
		wantEmails int
	}{
		{"open wish is claimed", func(e *env) { e.seedWish("w1", wish.Open) }, "w1", http.StatusOK, wish.Claimed, 1},
		{"already claimed", func(e *env) { e.seedWish("w1", wish.Claimed, withDonor) }, "w1", http.StatusConflict, wish.Claimed, 0},
		{"delivered", func(e *env) { e.seedWish("w1", wish.Delivered, withDonor) }, "w1", http.StatusConflict, wish.Delivered, 0},
		{"still in review is hidden", func(e *env) { e.seedWish("w1", wish.PendingReview) }, "w1", http.StatusNotFound, wish.PendingReview, 0},
		{"missing", func(*env) {}, "nope", http.StatusNotFound, "", 0},
		{"bad id", func(*env) {}, "../etc", http.StatusBadRequest, "", 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			tt.seed(e)
			res := call(t, e.api.ClaimWish, with(donorReq(), tt.wishID, ""))
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if tt.wantStatus != "" {
				if got := e.wishStatus(t, tt.wishID); got != tt.wantStatus {
					t.Errorf("stored status = %s, want %s", got, tt.wantStatus)
				}
			}
			if got := e.ses.count(); got != tt.wantEmails {
				t.Errorf("emails sent = %d, want %d", got, tt.wantEmails)
			}
			if tt.wantCode != http.StatusOK {
				return
			}
			var body struct {
				Data struct {
					EmailSent bool `json:"emailSent"`
					DropOff   struct {
						Address string `json:"address"`
					} `json:"dropOff"`
				} `json:"data"`
			}
			if err := json.Unmarshal([]byte(res.Body), &body); err != nil {
				t.Fatal(err)
			}
			if !body.Data.EmailSent || body.Data.DropOff.Address != "1 Hill Road, Siliguri" {
				t.Errorf("unexpected body %s", res.Body)
			}
			if text := e.ses.lastText(); !strings.Contains(text, "1 Hill Road, Siliguri") || strings.Contains(text, secretKey) {
				t.Errorf("drop-off email text wrong: %q", text)
			}
			if e.db.item("Donors", donorSub) == nil {
				t.Error("donor profile was not created on first claim")
			}
		})
	}
}

func TestClaimWishConditionalCheckFailure(t *testing.T) {
	// DynamoDB rejects the conditional write (another donor won between our read and write).
	e := newEnv(t)
	e.seedWish("w1", wish.Claimed, withDonor)
	e.db.updateErr = &types.ConditionalCheckFailedException{Message: strPtr("condition failed")}
	res := call(t, e.api.ClaimWish, with(donorReq(), "w1", ""))
	if res.StatusCode != http.StatusConflict || errorCode(t, res) != "conflict" {
		t.Fatalf("got %d %s, want 409 conflict", res.StatusCode, res.Body)
	}
	if e.ses.count() != 0 {
		t.Error("loser of the race got an email")
	}
}

func TestClaimWishRace(t *testing.T) {
	e := newEnv(t)
	e.seedWish("w1", wish.Open)
	const donors = 20
	codes := make([]int, donors)
	var wg sync.WaitGroup
	for i := range donors {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := donorReq()
			req.RequestContext.Authorizer = claims(fmt.Sprintf("donor-%d", i), "donor", "email", fmt.Sprintf("d%d@example.com", i))
			res, err := e.api.ClaimWish(context.Background(), with(req, "w1", ""))
			if err != nil {
				t.Error(err)
				return
			}
			codes[i] = res.StatusCode
		}()
	}
	wg.Wait()
	won, lost := 0, 0
	for _, c := range codes {
		switch c {
		case http.StatusOK:
			won++
		case http.StatusConflict:
			lost++
		default:
			t.Errorf("unexpected status %d", c)
		}
	}
	if won != 1 || lost != donors-1 {
		t.Fatalf("won=%d lost=%d, want exactly one winner", won, lost)
	}
	if e.ses.count() != 1 {
		t.Errorf("emails = %d, want 1", e.ses.count())
	}
}

func TestClaimWishEmailFailureKeepsClaim(t *testing.T) {
	e := newEnv(t)
	e.seedWish("w1", wish.Open)
	e.ses.err = errors.New("ses down")
	res := call(t, e.api.ClaimWish, with(donorReq(), "w1", ""))
	if res.StatusCode != http.StatusOK || !strings.Contains(res.Body, `"emailSent":false`) {
		t.Fatalf("got %d %s", res.StatusCode, res.Body)
	}
	if got := e.wishStatus(t, "w1"); got != wish.Claimed {
		t.Errorf("status = %s, want Claimed", got)
	}
}

func TestStatusTransitions(t *testing.T) {
	type step struct {
		name     string
		from     wish.Status
		h        func(*env) handlerFunc
		body     string
		owner    string
		wantCode int
		wantTo   wish.Status
	}
	approve := func(e *env) handlerFunc { return e.api.ApproveWish }
	update := func(e *env) handlerFunc { return e.api.UpdateStatus }
	reject := func(e *env) handlerFunc { return e.api.RejectWish }
	tests := []step{
		{"approve PendingReview -> Open", wish.PendingReview, approve, "", ngoA, http.StatusOK, wish.Open},
		{"approve Open again", wish.Open, approve, "", ngoA, http.StatusConflict, wish.Open},
		{"approve Claimed", wish.Claimed, approve, "", ngoA, http.StatusConflict, wish.Claimed},
		{"approve another NGO's wish", wish.PendingReview, approve, "", ngoB, http.StatusForbidden, wish.PendingReview},
		{"Claimed -> GiftReceived", wish.Claimed, update, `{"status":"GiftReceived"}`, ngoA, http.StatusOK, wish.GiftReceived},
		{"GiftReceived -> Delivered", wish.GiftReceived, update, `{"status":"Delivered"}`, ngoA, http.StatusOK, wish.Delivered},
		{"Open -> GiftReceived skips claim", wish.Open, update, `{"status":"GiftReceived"}`, ngoA, http.StatusConflict, wish.Open},
		{"Claimed -> Delivered skips a step", wish.Claimed, update, `{"status":"Delivered"}`, ngoA, http.StatusConflict, wish.Claimed},
		{"Delivered -> GiftReceived goes back", wish.Delivered, update, `{"status":"GiftReceived"}`, ngoA, http.StatusConflict, wish.Delivered},
		{"Delivered -> Delivered again", wish.Delivered, update, `{"status":"Delivered"}`, ngoA, http.StatusConflict, wish.Delivered},
		{"status Open via update", wish.PendingReview, update, `{"status":"Open"}`, ngoA, http.StatusBadRequest, wish.PendingReview},
		{"status Claimed via update", wish.Open, update, `{"status":"Claimed"}`, ngoA, http.StatusBadRequest, wish.Open},
		{"unknown status", wish.Claimed, update, `{"status":"Lost"}`, ngoA, http.StatusBadRequest, wish.Claimed},
		{"another NGO's wish", wish.Claimed, update, `{"status":"GiftReceived"}`, ngoB, http.StatusForbidden, wish.Claimed},
		{"reject PendingReview", wish.PendingReview, reject, `{"reason":"unreadable"}`, ngoA, http.StatusOK, wish.Rejected},
		{"reject Open", wish.Open, reject, `{"reason":"unreadable"}`, ngoA, http.StatusConflict, wish.Open},
		{"reject Rejected again", wish.Rejected, reject, `{"reason":"other"}`, ngoA, http.StatusConflict, wish.Rejected},
		{"reject another NGO's wish", wish.PendingReview, reject, `{"reason":"unsafe"}`, ngoB, http.StatusForbidden, wish.PendingReview},
		{"reject unknown reason", wish.PendingReview, reject, `{"reason":"meh"}`, ngoA, http.StatusBadRequest, wish.PendingReview},
		{"reject without reason", wish.PendingReview, reject, `{}`, ngoA, http.StatusBadRequest, wish.PendingReview},
		{"approve Rejected", wish.Rejected, approve, "", ngoA, http.StatusConflict, wish.Rejected},
		{"Rejected -> GiftReceived", wish.Rejected, update, `{"status":"GiftReceived"}`, ngoA, http.StatusConflict, wish.Rejected},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			e.seedWish("w1", tt.from, withDonor)
			e.db.put("Donors", wish.Donor{DonorID: donorSub, Name: "Asha", Email: donorEmail})
			res := call(t, tt.h(e), with(ngoReq(tt.owner), "w1", tt.body))
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if got := e.wishStatus(t, "w1"); got != tt.wantTo {
				t.Errorf("stored status = %s, want %s", got, tt.wantTo)
			}
		})
	}
}

func TestUpdateStatusDelivered(t *testing.T) {
	const note = "thank-you/w1/note-1.jpg"
	tests := []struct {
		name      string
		body      string
		noteInS3  bool
		wantCode  int
		wantEmail string // substring of the email text; empty means no email expected
	}{
		{"with thank-you note", `{"status":"Delivered","thankYouNotePath":"` + note + `"}`, true, http.StatusOK, cdn + "/" + note},
		{"without note", `{"status":"Delivered"}`, false, http.StatusOK, "Thank you for making a child smile"},
		{"note not ready yet", `{"status":"Delivered","thankYouNotePath":"` + note + `"}`, false, http.StatusConflict, ""},
		{"note for another wish", `{"status":"Delivered","thankYouNotePath":"thank-you/w2/note-1.jpg"}`, true, http.StatusBadRequest, ""},
		{"original letter as note", `{"status":"Delivered","thankYouNotePath":"` + secretKey + `"}`, true, http.StatusBadRequest, ""},
		{"unknown field", `{"status":"Delivered","x":1}`, false, http.StatusBadRequest, ""},
		{"webp note", `{"status":"Delivered","thankYouNotePath":"thank-you/w1/note-1.webp"}`, true, http.StatusBadRequest, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			e.seedWish("w1", wish.GiftReceived, withDonor)
			e.db.put("Donors", wish.Donor{DonorID: donorSub, Name: "Asha", Email: donorEmail})
			e.s3.keys[note] = tt.noteInS3
			e.s3.keys["thank-you/w1/note-1.webp"] = tt.noteInS3
			e.s3.keys[secretKey] = tt.noteInS3
			res := call(t, e.api.UpdateStatus, with(ngoReq(ngoA), "w1", tt.body))
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if tt.wantEmail == "" {
				if e.ses.count() != 0 {
					t.Error("unexpected email")
				}
				if got := e.wishStatus(t, "w1"); got != wish.GiftReceived {
					t.Errorf("status changed to %s on a failed update", got)
				}
				if tt.wantCode == http.StatusConflict && errorCode(t, res) != "note_not_ready" {
					t.Errorf("error code = %s", errorCode(t, res))
				}
				return
			}
			text := e.ses.lastText()
			if !strings.Contains(text, tt.wantEmail) {
				t.Errorf("email %q does not contain %q", text, tt.wantEmail)
			}
			if strings.Contains(text, secretKey) || strings.Contains(res.Body, secretKey) {
				t.Error("original letter key leaked")
			}
			if !strings.Contains(res.Body, `"emailSent":true`) {
				t.Errorf("body %s", res.Body)
			}
		})
	}
}

func TestReviewWish(t *testing.T) {
	tests := []struct {
		name     string
		from     wish.Status
		owner    string
		body     string
		wantCode int
	}{
		{"edit fields", wish.PendingReview, ngoA, `{"wishText":"A football","giftPrice":800,"childAge":10,"city":"Darjeeling"}`, http.StatusOK},
		{"not in review", wish.Open, ngoA, `{"city":"Delhi"}`, http.StatusConflict},
		{"other NGO", wish.PendingReview, ngoB, `{"city":"Delhi"}`, http.StatusForbidden},
		{"empty body", wish.PendingReview, ngoA, `{}`, http.StatusBadRequest},
		{"no body", wish.PendingReview, ngoA, ``, http.StatusBadRequest},
		{"unknown field", wish.PendingReview, ngoA, `{"originalImageKey":"x"}`, http.StatusBadRequest},
		{"age out of range", wish.PendingReview, ngoA, `{"childAge":40}`, http.StatusBadRequest},
		{"blank text", wish.PendingReview, ngoA, `{"wishText":"   "}`, http.StatusBadRequest},
		{"bad json", wish.PendingReview, ngoA, `{`, http.StatusBadRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			e.seedWish("w1", tt.from)
			res := call(t, e.api.ReviewWish, with(ngoReq(tt.owner), "w1", tt.body))
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if tt.wantCode == http.StatusOK && !strings.Contains(res.Body, `"city":"Darjeeling"`) {
				t.Errorf("body %s", res.Body)
			}
			if tt.wantCode >= 400 && errorCode(t, res) == "" {
				t.Errorf("error body missing code: %s", res.Body)
			}
		})
	}
}

// privateStrings must never appear in a public response.
var privateStrings = []string{secretKey, "originalImageKey", secretName, secretSchool, secretAddress, "donorId", donorSub, "ngoId"}

func assertNoPrivate(t *testing.T, body string, extra ...string) {
	t.Helper()
	for _, s := range append(privateStrings, extra...) {
		if strings.Contains(body, s) {
			t.Errorf("response leaks %q: %s", s, body)
		}
	}
}

func TestPublicResponsesHidePrivateFields(t *testing.T) {
	e := newEnv(t)
	e.seedWish("open1", wish.Open)
	e.seedWish("claimed1", wish.Claimed, withDonor)
	e.seedWish("review1", wish.PendingReview)
	e.db.queryFn = func(*dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
		return &dynamodb.QueryOutput{Items: []map[string]types.AttributeValue{e.db.item("Wishes", "open1"), e.db.item("Wishes", "claimed1")}}, nil
	}

	t.Run("getWish", func(t *testing.T) {
		for _, id := range []string{"open1", "claimed1"} {
			res := call(t, e.api.GetWish, with(anonReq(), id, ""))
			if res.StatusCode != http.StatusOK {
				t.Fatalf("%s: status %d", id, res.StatusCode)
			}
			assertNoPrivate(t, res.Body)
		}
	})
	t.Run("getWish hides wishes in review", func(t *testing.T) {
		if res := call(t, e.api.GetWish, with(anonReq(), "review1", "")); res.StatusCode != http.StatusNotFound {
			t.Fatalf("status %d, want 404", res.StatusCode)
		}
	})
	t.Run("listWishes", func(t *testing.T) {
		res := call(t, e.api.ListWishes, anonReq())
		if res.StatusCode != http.StatusOK || !strings.Contains(res.Body, "open1") {
			t.Fatalf("status %d body %s", res.StatusCode, res.Body)
		}
		assertNoPrivate(t, res.Body)
	})
	t.Run("claimWish", func(t *testing.T) {
		res := call(t, e.api.ClaimWish, with(donorReq(), "open1", ""))
		if res.StatusCode != http.StatusOK {
			t.Fatalf("status %d", res.StatusCode)
		}
		// The claimer may see the NGO drop-off address, nothing about the child.
		assertNoPrivate(t, res.Body)
	})
	t.Run("ngo responses never include the original key or donor", func(t *testing.T) {
		res := call(t, e.api.ApproveWish, with(ngoReq(ngoA), "review1", ""))
		if res.StatusCode != http.StatusOK {
			t.Fatalf("status %d %s", res.StatusCode, res.Body)
		}
		for _, s := range []string{secretKey, "originalImageKey", "donorId", secretName, secretSchool, secretAddress} {
			if strings.Contains(res.Body, s) {
				t.Errorf("NGO response leaks %q", s)
			}
		}
	})
}

func TestListWishes(t *testing.T) {
	page := func(n int, last bool) *dynamodb.QueryOutput {
		out := &dynamodb.QueryOutput{}
		for i := range n {
			item, _ := attributevalue.MarshalMap(wish.Wish{WishID: fmt.Sprintf("w%d", i), Status: wish.Open, City: "Siliguri", WishText: "x", NGOID: ngoA, OriginalImageKey: secretKey})
			out.Items = append(out.Items, item)
		}
		if !last {
			out.LastEvaluatedKey = map[string]types.AttributeValue{
				"wishId": &types.AttributeValueMemberS{Value: "w-last"},
				"status": &types.AttributeValueMemberS{Value: "Open"},
				"city":   &types.AttributeValueMemberS{Value: "Siliguri"},
			}
		}
		return out
	}
	tests := []struct {
		name       string
		query      map[string]string
		pages      []*dynamodb.QueryOutput
		wantCode   int
		wantItems  int
		wantNext   bool
		wantFilter bool
	}{
		{"default page", nil, []*dynamodb.QueryOutput{page(3, true)}, http.StatusOK, 3, false, false},
		{"more pages", map[string]string{"limit": "2"}, []*dynamodb.QueryOutput{page(2, false)}, http.StatusOK, 2, true, false},
		{"over-read is cut to limit", map[string]string{"limit": "2", "minPrice": "100"}, []*dynamodb.QueryOutput{page(1, false), page(2, false)}, http.StatusOK, 2, true, true},
		{"city and price filters", map[string]string{"city": "Siliguri", "minPrice": "100", "maxPrice": "2000"}, []*dynamodb.QueryOutput{page(1, true)}, http.StatusOK, 1, false, true},
		{"claimed board", map[string]string{"status": "Claimed"}, []*dynamodb.QueryOutput{page(0, true)}, http.StatusOK, 0, false, false},
		{"review queue is not public", map[string]string{"status": "PendingReview"}, nil, http.StatusBadRequest, 0, false, false},
		{"unknown status", map[string]string{"status": "Nope"}, nil, http.StatusBadRequest, 0, false, false},
		{"limit too big", map[string]string{"limit": "51"}, nil, http.StatusBadRequest, 0, false, false},
		{"limit zero", map[string]string{"limit": "0"}, nil, http.StatusBadRequest, 0, false, false},
		{"negative price", map[string]string{"minPrice": "-1"}, nil, http.StatusBadRequest, 0, false, false},
		{"min above max", map[string]string{"minPrice": "500", "maxPrice": "100"}, nil, http.StatusBadRequest, 0, false, false},
		{"garbage cursor", map[string]string{"cursor": "!!!"}, nil, http.StatusBadRequest, 0, false, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			calls := 0
			e.db.queryFn = func(in *dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
				if *in.IndexName != store.StatusCityIndex {
					t.Errorf("index = %s", *in.IndexName)
				}
				calls++
				return tt.pages[calls-1], nil
			}
			req := anonReq()
			req.QueryStringParameters = tt.query
			res := call(t, e.api.ListWishes, req)
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if tt.wantCode != http.StatusOK {
				return
			}
			var body struct {
				Data []json.RawMessage `json:"data"`
				Meta struct {
					HasNext    bool   `json:"hasNext"`
					NextCursor string `json:"nextCursor"`
				} `json:"meta"`
			}
			if err := json.Unmarshal([]byte(res.Body), &body); err != nil {
				t.Fatal(err)
			}
			if len(body.Data) != tt.wantItems || body.Meta.HasNext != tt.wantNext || (body.Meta.NextCursor != "") != tt.wantNext {
				t.Errorf("items=%d hasNext=%v cursor=%q", len(body.Data), body.Meta.HasNext, body.Meta.NextCursor)
			}
			if got := e.db.queries[0].FilterExpression != nil; got != tt.wantFilter {
				t.Errorf("filter present = %v, want %v", got, tt.wantFilter)
			}
			assertNoPrivate(t, res.Body)
		})
	}
}

func TestListWishesCursorRoundTrip(t *testing.T) {
	e := newEnv(t)
	e.db.queryFn = func(in *dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
		if in.ExclusiveStartKey == nil {
			item, _ := attributevalue.MarshalMap(wish.Wish{WishID: "w1", Status: wish.Open, City: "Siliguri"})
			return &dynamodb.QueryOutput{Items: []map[string]types.AttributeValue{item}, LastEvaluatedKey: map[string]types.AttributeValue{
				"wishId": &types.AttributeValueMemberS{Value: "w1"},
				"status": &types.AttributeValueMemberS{Value: "Open"},
				"city":   &types.AttributeValueMemberS{Value: "Siliguri"},
			}}, nil
		}
		if got := in.ExclusiveStartKey["wishId"].(*types.AttributeValueMemberS).Value; got != "w1" {
			t.Errorf("start key = %s", got)
		}
		return &dynamodb.QueryOutput{}, nil
	}
	req := anonReq()
	req.QueryStringParameters = map[string]string{"limit": "1"}
	first := call(t, e.api.ListWishes, req)
	var body struct {
		Meta struct {
			NextCursor string `json:"nextCursor"`
		} `json:"meta"`
	}
	if err := json.Unmarshal([]byte(first.Body), &body); err != nil || body.Meta.NextCursor == "" {
		t.Fatalf("no cursor in %s", first.Body)
	}
	req.QueryStringParameters = map[string]string{"limit": "1", "cursor": body.Meta.NextCursor}
	if res := call(t, e.api.ListWishes, req); res.StatusCode != http.StatusOK {
		t.Fatalf("second page: %d %s", res.StatusCode, res.Body)
	}
	// A cursor from the Open board can't be replayed against another status.
	req.QueryStringParameters = map[string]string{"status": "Claimed", "cursor": body.Meta.NextCursor}
	if res := call(t, e.api.ListWishes, req); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("mismatched cursor: %d", res.StatusCode)
	}
}

func TestUploadURL(t *testing.T) {
	tests := []struct {
		name      string
		body      string
		wantCode  int
		wantKey   string // key prefix
		wantExt   string
		wantNote  bool
		seedState wish.Status
	}{
		{"jpeg letter", `{"contentType":"image/jpeg"}`, http.StatusOK, "letters/" + ngoA + "/", ".jpg", false, ""},
		{"png letter, explicit purpose", `{"contentType":"image/png","purpose":"letter"}`, http.StatusOK, "letters/" + ngoA + "/", ".png", false, ""},
		{"letter with wishId", `{"contentType":"image/png","wishId":"w1"}`, http.StatusBadRequest, "", "", false, ""},
		{"pdf rejected", `{"contentType":"application/pdf"}`, http.StatusBadRequest, "", "", false, ""},
		{"webp rejected", `{"contentType":"image/webp"}`, http.StatusBadRequest, "", "", false, ""},
		{"heic rejected", `{"contentType":"image/heic"}`, http.StatusBadRequest, "", "", false, ""},
		{"missing body", ``, http.StatusBadRequest, "", "", false, ""},
		{"extra field", `{"contentType":"image/png","key":"letters/x"}`, http.StatusBadRequest, "", "", false, ""},
		{"unknown purpose", `{"contentType":"image/png","purpose":"selfie"}`, http.StatusBadRequest, "", "", false, ""},
		{"thank-you note, claimed", `{"contentType":"image/jpeg","purpose":"thankYou","wishId":"w1"}`, http.StatusOK, "thank-you/" + ngoA + "/w1/", ".jpg", true, wish.Claimed},
		{"thank-you note, gift received", `{"contentType":"image/png","purpose":"thankYou","wishId":"w1"}`, http.StatusOK, "thank-you/" + ngoA + "/w1/", ".png", true, wish.GiftReceived},
		{"thank-you note without wishId", `{"contentType":"image/png","purpose":"thankYou"}`, http.StatusBadRequest, "", "", false, ""},
		{"thank-you note, bad wishId", `{"contentType":"image/png","purpose":"thankYou","wishId":"../x"}`, http.StatusBadRequest, "", "", false, ""},
		{"thank-you note, open wish", `{"contentType":"image/png","purpose":"thankYou","wishId":"w1"}`, http.StatusConflict, "", "", false, wish.Open},
		{"thank-you note, delivered", `{"contentType":"image/png","purpose":"thankYou","wishId":"w1"}`, http.StatusConflict, "", "", false, wish.Delivered},
		{"thank-you note, missing wish", `{"contentType":"image/png","purpose":"thankYou","wishId":"nope"}`, http.StatusNotFound, "", "", false, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			if tt.seedState != "" {
				e.seedWish("w1", tt.seedState, withDonor)
			}
			res := call(t, e.api.UploadURL, with(ngoReq(ngoA), "", tt.body))
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if tt.wantCode != http.StatusOK {
				if len(e.presigner.keys) != 0 {
					t.Errorf("presigned a form on a failed request")
				}
				return
			}
			if len(e.presigner.keys) != 1 {
				t.Fatalf("presigned %d keys", len(e.presigner.keys))
			}
			key := e.presigner.keys[0]
			if !strings.HasPrefix(key, tt.wantKey) || !strings.HasSuffix(key, tt.wantExt) {
				t.Errorf("key = %s", key)
			}
			var body struct {
				Data struct {
					Method           string            `json:"method"`
					Fields           map[string]string `json:"fields"`
					MaxBytes         int               `json:"maxBytes"`
					ThankYouNotePath *string           `json:"thankYouNotePath"`
				} `json:"data"`
			}
			if err := json.Unmarshal([]byte(res.Body), &body); err != nil {
				t.Fatal(err)
			}
			d := body.Data
			if d.Method != "POST" || d.MaxBytes != handler.MaxUploadBytes {
				t.Errorf("method %s, maxBytes %d", d.Method, d.MaxBytes)
			}
			// The policy pins the size and the content type, and the form sends that type.
			conds := fmt.Sprint(e.presigner.conditions[0])
			if !strings.Contains(conds, fmt.Sprintf("content-length-range 1 %d", handler.MaxUploadBytes)) {
				t.Errorf("no size condition: %s", conds)
			}
			ct := d.Fields["Content-Type"]
			if ct == "" || !strings.Contains(conds, "Content-Type:"+ct) {
				t.Errorf("content type field %q not pinned by %s", ct, conds)
			}
			if tt.wantNote {
				if d.ThankYouNotePath == nil || !strings.HasPrefix(*d.ThankYouNotePath, "thank-you/w1/") ||
					strings.Contains(*d.ThankYouNotePath, ngoA) {
					t.Errorf("thankYouNotePath = %v", d.ThankYouNotePath)
				}
			} else if d.ThankYouNotePath != nil {
				t.Errorf("unexpected thankYouNotePath %s", *d.ThankYouNotePath)
			}
			if res.Headers["Access-Control-Allow-Origin"] != "http://localhost:5173" {
				t.Errorf("missing CORS header: %v", res.Headers)
			}
		})
	}
}

func TestHealth(t *testing.T) {
	e := newEnv(t)
	res := call(t, e.api.Health, anonReq())
	if res.StatusCode != http.StatusOK || !strings.Contains(res.Body, `"status":"ok"`) {
		t.Fatalf("got %d %s", res.StatusCode, res.Body)
	}
}

func TestClaimWithoutDropOffAddress(t *testing.T) {
	tests := []struct {
		name string
		seed func(*env)
	}{
		{"no NGO profile", func(e *env) { e.seedWish("w1", wish.Open, func(m map[string]any) { m["ngoId"] = "ngo-new" }) }},
		{"profile without address", func(e *env) {
			e.db.put("NGOs", wish.NGO{NGOID: "ngo-new", Name: "New Home", City: "Siliguri"})
			e.seedWish("w1", wish.Open, func(m map[string]any) { m["ngoId"] = "ngo-new" })
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			tt.seed(e)
			res := call(t, e.api.ClaimWish, with(donorReq(), "w1", ""))
			if res.StatusCode != http.StatusOK {
				t.Fatalf("status = %d (body %s)", res.StatusCode, res.Body)
			}
			var body struct {
				Data struct {
					DropOffAvailable bool            `json:"dropOffAvailable"`
					DropOff          json.RawMessage `json:"dropOff"`
					Notice           string          `json:"notice"`
					EmailSent        bool            `json:"emailSent"`
				} `json:"data"`
			}
			if err := json.Unmarshal([]byte(res.Body), &body); err != nil {
				t.Fatal(err)
			}
			d := body.Data
			if d.DropOffAvailable || d.DropOff != nil || d.EmailSent || d.Notice != wish.NoDropOffNotice {
				t.Errorf("unexpected body %s", res.Body)
			}
			if got := e.wishStatus(t, "w1"); got != wish.Claimed {
				t.Errorf("status = %s, want Claimed", got)
			}
			if e.ses.count() != 0 {
				t.Error("email sent without a drop-off address")
			}
		})
	}
}

func TestClaimWithDropOffSaysAvailable(t *testing.T) {
	e := newEnv(t)
	e.seedWish("w1", wish.Open)
	res := call(t, e.api.ClaimWish, with(donorReq(), "w1", ""))
	if !strings.Contains(res.Body, `"dropOffAvailable":true`) || strings.Contains(res.Body, `"notice"`) {
		t.Fatalf("body %s", res.Body)
	}
}

func TestNGORoutesNeedNGOID(t *testing.T) {
	e := newEnv(t)
	noID := events.APIGatewayProxyRequest{RequestContext: events.APIGatewayProxyRequestContext{Authorizer: claims("staff-1", "ngo")}}
	for name, h := range map[string]handlerFunc{
		"uploadUrl":     e.api.UploadURL,
		"getNgoProfile": e.api.GetNGOProfile,
		"listNgoWishes": e.api.ListNGOWishes,
	} {
		t.Run(name, func(t *testing.T) {
			res := call(t, h, with(noID, "", `{"contentType":"image/jpeg"}`))
			if res.StatusCode != http.StatusForbidden || !strings.Contains(res.Body, "No NGO is linked") {
				t.Fatalf("got %d %s", res.StatusCode, res.Body)
			}
		})
	}
}

func TestNGOProfile(t *testing.T) {
	const newNGO = "ngo-new"
	e := newEnv(t)

	if res := call(t, e.api.GetNGOProfile, ngoReq(newNGO)); res.StatusCode != http.StatusNotFound {
		t.Fatalf("get before save: %d %s", res.StatusCode, res.Body)
	}

	tests := []struct {
		name     string
		req      events.APIGatewayProxyRequest
		body     string
		wantCode int
	}{
		{"donor can't save", donorReq(), `{"name":"X","city":"Y","address":"Z"}`, http.StatusForbidden},
		{"missing address", ngoReq(newNGO), `{"name":"X","city":"Y"}`, http.StatusBadRequest},
		{"blank name", ngoReq(newNGO), `{"name":"  ","city":"Y","address":"Z"}`, http.StatusBadRequest},
		{"control character", ngoReq(newNGO), `{"name":"X\u0007","city":"Y","address":"Z"}`, http.StatusBadRequest},
		{"too long city", ngoReq(newNGO), `{"name":"X","city":"` + strings.Repeat("c", 101) + `","address":"Z"}`, http.StatusBadRequest},
		{"unknown field", ngoReq(newNGO), `{"name":"X","city":"Y","address":"Z","ngoId":"ngo-a"}`, http.StatusBadRequest},
		{"saved", ngoReq(newNGO), `{"name":" Sunrise Home ","city":"Siliguri","address":"5 Demo Street\r\nSiliguri"}`, http.StatusOK},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res := call(t, e.api.PutNGOProfile, with(tt.req, "", tt.body))
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
		})
	}

	res := call(t, e.api.GetNGOProfile, ngoReq(newNGO))
	var body struct {
		Data struct {
			NgoID, Name, City, Address string
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(res.Body), &body); err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("get after save: %d %s", res.StatusCode, res.Body)
	}
	if d := body.Data; d.NgoID != newNGO || d.Name != "Sunrise Home" || d.Address != "5 Demo Street\nSiliguri" {
		t.Errorf("profile = %+v", d)
	}
	if _, ok := e.db.item("NGOs", newNGO)["createdAt"]; !ok {
		t.Error("createdAt not set on first save")
	}

	// Updating an existing NGO keeps fields the profile doesn't manage, and stays scoped to
	// the caller's own NGO.
	call(t, e.api.PutNGOProfile, with(ngoReq(ngoA), "", `{"name":"Hope Home","city":"Siliguri","address":"2 New Road"}`))
	var stored wish.NGO
	if err := attributevalue.UnmarshalMap(e.db.item("NGOs", ngoA), &stored); err != nil {
		t.Fatal(err)
	}
	if stored.Address != "2 New Road" || stored.ContactEmail != "hope@example.org" {
		t.Errorf("stored = %+v", stored)
	}
	if strings.Contains(call(t, e.api.GetNGOProfile, ngoReq(ngoA)).Body, "hope@example.org") {
		t.Error("profile response exposes the contact email")
	}
}

func TestListNGOWishes(t *testing.T) {
	e := newEnv(t)
	e.seedWish("w1", wish.PendingReview)
	tests := []struct {
		name       string
		query      map[string]string
		wantCode   int
		wantStatus string // expected key condition value for status; empty means none
	}{
		{"review queue", map[string]string{"status": "PendingReview"}, http.StatusOK, "PendingReview"},
		{"all statuses", nil, http.StatusOK, ""},
		{"bad status", map[string]string{"status": "Lost"}, http.StatusBadRequest, ""},
		{"bad limit", map[string]string{"limit": "0"}, http.StatusBadRequest, ""},
		{"limit too high", map[string]string{"limit": "51"}, http.StatusBadRequest, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e.db.queries = nil
			e.db.queryFn = func(*dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
				return &dynamodb.QueryOutput{Items: []map[string]types.AttributeValue{e.db.item("Wishes", "w1")}}, nil
			}
			req := ngoReq(ngoA)
			req.QueryStringParameters = tt.query
			res := call(t, e.api.ListNGOWishes, req)
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if tt.wantCode != http.StatusOK {
				return
			}
			q := e.db.queries[0]
			if *q.IndexName != store.NGOStatusIndex {
				t.Errorf("index = %s", *q.IndexName)
			}
			var values []string
			for _, v := range q.ExpressionAttributeValues {
				values = append(values, v.(*types.AttributeValueMemberS).Value)
			}
			want := []string{ngoA}
			if tt.wantStatus != "" {
				want = append(want, tt.wantStatus)
			}
			slices.Sort(values)
			slices.Sort(want)
			if !slices.Equal(values, want) {
				t.Errorf("key values = %v, want %v", values, want)
			}
			if !strings.Contains(res.Body, `"wishId":"w1"`) || !strings.Contains(res.Body, `"status":"PendingReview"`) {
				t.Errorf("body %s", res.Body)
			}
			// The NGO view has the NGO's own id, but nothing private about the child or donor.
			for _, s := range []string{secretKey, "originalImageKey", secretName, secretSchool, secretAddress, "donorId", donorSub} {
				if strings.Contains(res.Body, s) {
					t.Errorf("response leaks %q", s)
				}
			}
		})
	}
}

func TestListNGOWishesCursorIsScopedToNGO(t *testing.T) {
	e := newEnv(t)
	e.db.queryFn = func(*dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
		return &dynamodb.QueryOutput{LastEvaluatedKey: map[string]types.AttributeValue{
			"wishId": &types.AttributeValueMemberS{Value: "w9"},
			"ngoId":  &types.AttributeValueMemberS{Value: ngoA},
			"status": &types.AttributeValueMemberS{Value: "Open"},
		}}, nil
	}
	first := call(t, e.api.ListNGOWishes, ngoReq(ngoA))
	var body struct {
		Meta struct {
			NextCursor string `json:"nextCursor"`
		} `json:"meta"`
	}
	if err := json.Unmarshal([]byte(first.Body), &body); err != nil || body.Meta.NextCursor == "" {
		t.Fatalf("no cursor in %s", first.Body)
	}
	own := ngoReq(ngoA)
	own.QueryStringParameters = map[string]string{"cursor": body.Meta.NextCursor}
	if res := call(t, e.api.ListNGOWishes, own); res.StatusCode != http.StatusOK {
		t.Fatalf("own cursor: %d %s", res.StatusCode, res.Body)
	}
	// Another NGO can't page through ngoA's wishes with ngoA's cursor.
	other := ngoReq(ngoB)
	other.QueryStringParameters = map[string]string{"cursor": body.Meta.NextCursor}
	if res := call(t, e.api.ListNGOWishes, other); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("foreign cursor: %d %s", res.StatusCode, res.Body)
	}
	// A board cursor (different key shape) is rejected too.
	if res := call(t, e.api.ListNGOWishes, func() events.APIGatewayProxyRequest {
		r := ngoReq(ngoA)
		r.QueryStringParameters = map[string]string{"cursor": "eyJ3aXNoSWQiOiJ3MSIsInN0YXR1cyI6Ik9wZW4iLCJjaXR5IjoiWCJ9"}
		return r
	}()); res.StatusCode != http.StatusBadRequest {
		t.Fatalf("board cursor: %d", res.StatusCode)
	}
}

func TestListWishesNormalizesCity(t *testing.T) {
	e := newEnv(t)
	e.db.queryFn = func(in *dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
		return &dynamodb.QueryOutput{}, nil
	}
	req := anonReq()
	req.QueryStringParameters = map[string]string{"city": "  new   delhi "}
	res := call(t, e.api.ListWishes, req)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d (body %s)", res.StatusCode, res.Body)
	}
	found := false
	for _, v := range e.db.queries[0].ExpressionAttributeValues {
		if s, ok := v.(*types.AttributeValueMemberS); ok && s.Value == "New Delhi" {
			found = true
		}
	}
	if !found {
		t.Errorf("query values %v do not hold the tidied city", e.db.queries[0].ExpressionAttributeValues)
	}
}
