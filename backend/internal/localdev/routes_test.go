package localdev

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/Cheetos-gif/wish-tree/backend/internal/handler"
)

// call is one request that reached an operation.
type call struct {
	op     string
	ev     handler.Request
	claims map[string]any
}

// recordingOps returns an operation map whose entries record the event they were given.
func recordingOps(calls *[]call) map[string]operation {
	ops := map[string]operation{}
	for id := range operations(handler.New(handler.Deps{})) {
		ops[id] = func(_ context.Context, ev handler.Request) (handler.Response, error) {
			var claims map[string]any
			if c, ok := ev.RequestContext.Authorizer["claims"].(map[string]any); ok {
				claims = c
			}
			*calls = append(*calls, call{op: id, ev: ev, claims: claims})
			return handler.Response{StatusCode: http.StatusOK, Body: `{"op":"` + id + `"}`}, nil
		}
	}
	return ops
}

func TestEveryOperationIsRouted(t *testing.T) {
	h := newHarness(t)
	var calls []call
	h.srv = h.serve(recordingOps(&calls), slog.New(slog.DiscardHandler))
	donor := h.token("donor@local.test")
	ngo := h.token("ngo1@local.test")

	tests := []struct {
		op, method, path, token, body string
		wantWish                      string
		wantQuery                     map[string]string
	}{
		{"health", "GET", "/health", "", "", "", nil},
		{"uploadUrl", "POST", "/upload-url", ngo, `{"contentType":"image/jpeg"}`, "", nil},
		{"listWishes", "GET", "/wishes?city=Siliguri&minPrice=100&limit=5", "", "", "", map[string]string{"city": "Siliguri", "minPrice": "100", "limit": "5"}},
		{"getWish", "GET", "/wishes/demo-wish-03", "", "", "demo-wish-03", nil},
		{"claimWish", "POST", "/wishes/demo-wish-03/claim", donor, "", "demo-wish-03", nil},
		{"reviewWish", "PUT", "/wishes/demo-wish-01/review", ngo, `{"city":"Siliguri"}`, "demo-wish-01", nil},
		{"approveWish", "POST", "/wishes/demo-wish-01/approve", ngo, "", "demo-wish-01", nil},
		{"rejectWish", "POST", "/wishes/demo-wish-02/reject", ngo, `{"reason":"unreadable"}`, "demo-wish-02", nil},
		{"updateStatus", "PATCH", "/wishes/demo-wish-04/status", ngo, `{"status":"GiftReceived"}`, "demo-wish-04", nil},
		{"getNgoProfile", "GET", "/ngo/profile", ngo, "", "", nil},
		{"putNgoProfile", "PUT", "/ngo/profile", ngo, `{"name":"N","city":"Siliguri","address":"A"}`, "", nil},
		{"listNgoWishes", "GET", "/ngo/wishes?status=Open", ngo, "", "", map[string]string{"status": "Open"}},
		{"getNgoWish", "GET", "/ngo/wishes/demo-wish-01", ngo, "", "demo-wish-01", nil},
		{"listMyWishes", "GET", "/me/wishes?limit=2", donor, "", "", map[string]string{"limit": "2"}},
		{"getMyWish", "GET", "/me/wishes/demo-wish-04", donor, "", "demo-wish-04", nil},
	}
	if len(tests) != 15 {
		t.Fatalf("want 15 operations, have %d cases", len(tests))
	}
	seen := map[string]bool{}
	for _, tc := range tests {
		t.Run(tc.op, func(t *testing.T) {
			calls = nil
			res := h.do(tc.method, tc.path, tc.token, tc.body)
			if res.status != http.StatusOK || len(calls) != 1 || calls[0].op != tc.op {
				t.Fatalf("status %d calls %+v body %s", res.status, calls, res.body)
			}
			ev := calls[0].ev
			seen[tc.op] = true
			if ev.HTTPMethod != tc.method {
				t.Errorf("method %q", ev.HTTPMethod)
			}
			if got := ev.PathParameters["wishId"]; got != tc.wantWish {
				t.Errorf("wishId %q, want %q", got, tc.wantWish)
			}
			for k, v := range tc.wantQuery {
				if ev.QueryStringParameters[k] != v || ev.MultiValueQueryStringParameters[k][0] != v {
					t.Errorf("query %s = %q", k, ev.QueryStringParameters[k])
				}
			}
			if ev.Body != tc.body || ev.IsBase64Encoded {
				t.Errorf("body %q", ev.Body)
			}
			if tc.token == "" && calls[0].claims != nil {
				t.Errorf("anonymous call got claims %v", calls[0].claims)
			}
			if tc.token == ngo && calls[0].claims["custom:ngoId"] != "demo-ngo-1" {
				t.Errorf("claims %v", calls[0].claims)
			}
		})
	}
	if len(seen) != 15 {
		t.Errorf("routed %d operations", len(seen))
	}
}

func TestBridgeKeepsHeadersAndRepeatedQuery(t *testing.T) {
	h := newHarness(t)
	var calls []call
	h.srv = h.serve(recordingOps(&calls), slog.New(slog.DiscardHandler))
	res := h.do("GET", "/wishes?city=Siliguri&city=Pune", "", "", "X-Trace", "abc")
	if res.status != http.StatusOK {
		t.Fatalf("status %d %s", res.status, res.body)
	}
	ev := calls[0].ev
	if got := ev.MultiValueQueryStringParameters["city"]; len(got) != 2 || got[1] != "Pune" {
		t.Errorf("multi-value query %v", got)
	}
	if ev.Headers["X-Trace"] != "abc" || ev.Resource != "/wishes" || ev.Path != "/wishes" {
		t.Errorf("event %+v", ev)
	}
}

func TestBuildRoutesRequiresExactOperations(t *testing.T) {
	h := newHarness(t)
	doc, err := loadSpec(context.Background(), h.cfg.SpecPath)
	if err != nil {
		t.Fatal(err)
	}
	if doc.OpenAPI != "3.0.1" || len(doc.Servers) != 0 {
		t.Errorf("spec not relabelled: %s servers %d", doc.OpenAPI, len(doc.Servers))
	}
	var calls []call
	missing := recordingOps(&calls)
	delete(missing, "getMyWish")
	extra := recordingOps(&calls)
	extra["deleteWish"] = extra["getWish"]
	for name, ops := range map[string]map[string]operation{"missing": missing, "unused": extra} {
		rt := &router{cfg: h.cfg, api: ops, sessions: h.sess, objects: h.bucket, log: slog.New(slog.DiscardHandler)}
		if _, err := rt.buildRoutes(doc); err == nil {
			t.Errorf("%s operation: want an error", name)
		}
	}
	// The same operationId on two routes is refused.
	dup, err := loadSpec(context.Background(), h.cfg.SpecPath)
	if err != nil {
		t.Fatal(err)
	}
	dup.Paths.Value("/me/wishes").Get.OperationID = "listNgoWishes"
	rt := &router{cfg: h.cfg, api: recordingOps(&calls), sessions: h.sess, objects: h.bucket, log: slog.New(slog.DiscardHandler)}
	if _, err := rt.buildRoutes(dup); err == nil || !strings.Contains(err.Error(), "twice") {
		t.Errorf("duplicate operationId: %v", err)
	}
}

func decodeError(t *testing.T, body string) (string, string) {
	t.Helper()
	var e errorBody
	if err := json.Unmarshal([]byte(body), &e); err != nil {
		t.Fatalf("not an error envelope: %s", body)
	}
	return e.Error.Code, e.Error.Message
}

func TestGatewayErrors(t *testing.T) {
	h := newHarness(t)
	donor := h.token("donor@local.test")
	ngo := h.token("ngo1@local.test")
	big := `{"name":"` + strings.Repeat("x", maxBodyBytes) + `","city":"c","address":"a"}`
	tests := []struct {
		name, method, path, token, body string
		status                          int
		code, msg                       string
	}{
		{"unknown route", "GET", "/nope", "", "", 404, "not_found", "No such route."},
		{"unsupported method", "DELETE", "/wishes/demo-wish-03", "", "", 404, "not_found", "No such route."},
		{"bad path parameter", "GET", "/wishes/bad%20id", "", "", 400, "validation_error", msgBadParameter},
		{"bad query", "GET", "/wishes?limit=500", "", "", 400, "validation_error", msgBadParameter},
		{"malformed JSON", "PUT", "/ngo/profile", ngo, `{"name":`, 400, "validation_error", msgBadBody},
		{"schema violation", "POST", "/wishes/demo-wish-02/reject", ngo, `{"reason":"<script>"}`, 400, "validation_error", msgBadBody},
		{"oversized body", "PUT", "/ngo/profile", ngo, big, 413, "payload_too_large", msgTooLarge},
		{"no token", "GET", "/me/wishes", "", "", 401, "unauthorized", "Sign in first."},
		{"unknown token", "GET", "/me/wishes", "local.forged", "", 401, "unauthorized", "Sign in first."},
		{"bearer of unknown token", "GET", "/me/wishes", "Bearer local.forged", "", 401, "unauthorized", "Sign in first."},
		{"wrong group", "GET", "/ngo/profile", donor, "", 403, "forbidden", ""},
		{"donor cannot upload", "POST", "/upload-url", donor, `{"contentType":"image/png"}`, 403, "forbidden", ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			res := h.do(tc.method, tc.path, tc.token, tc.body)
			code, msg := decodeError(t, res.body)
			if res.status != tc.status || code != tc.code || (tc.msg != "" && msg != tc.msg) {
				t.Fatalf("got %d %s %q", res.status, code, msg)
			}
			if strings.Contains(res.body, "<script>") || strings.Contains(res.body, "schema") {
				t.Errorf("validator text leaked: %s", res.body)
			}
		})
	}
}

// Every path parameter reaches validation and the handler, not only wishId.
func TestPathParametersOtherThanWishID(t *testing.T) {
	h := newHarness(t)
	donor := h.token("donor@local.test")
	if res := h.do("DELETE", "/push/subscriptions/"+strings.Repeat("a", 32), donor, ""); res.status != 204 {
		t.Errorf("delete subscription: %d %s", res.status, res.body)
	}
	if res := h.do("DELETE", "/push/subscriptions/not-hex", donor, ""); res.status != 400 {
		t.Errorf("bad subscription id: %d %s", res.status, res.body)
	}
}

func TestExpiredAndRevokedTokens(t *testing.T) {
	h := newHarness(t)
	tok := h.token("donor@local.test")
	if res := h.do("GET", "/me/wishes", tok, ""); res.status != 200 {
		t.Fatalf("fresh token: %d", res.status)
	}
	h.now = h.now.Add(sessionTTL + time.Second)
	if res := h.do("GET", "/me/wishes", tok, ""); res.status != 401 {
		t.Errorf("expired token: %d", res.status)
	}
	h.now = h.now.Add(-sessionTTL)
	tok = h.token("donor@local.test")
	if res := h.do("DELETE", "/__local/session", tok, ""); res.status != 204 {
		t.Fatalf("sign out: %d", res.status)
	}
	if res := h.do("GET", "/me/wishes", tok, ""); res.status != 401 {
		t.Errorf("revoked token: %d", res.status)
	}
}

func TestForgedClaimHeadersGrantNothing(t *testing.T) {
	h := newHarness(t)
	donor := h.token("donor@local.test")
	forged := []string{
		"X-Cognito-Groups", "ngo", "Cognito-Groups", "ngo", "X-Ngo-Id", "demo-ngo-1",
		"X-Claims", `{"cognito:groups":"ngo","custom:ngoId":"demo-ngo-1"}`, "X-Amzn-Oidc-Identity", "local-ngo-staff-1",
	}
	if res := h.do("GET", "/ngo/wishes", "", "", forged...); res.status != 401 {
		t.Errorf("anonymous with forged headers: %d", res.status)
	}
	if res := h.do("GET", "/ngo/wishes", donor, "", forged...); res.status != 403 {
		t.Errorf("donor with forged headers: %d %s", res.status, res.body)
	}
}

func TestNGOOwnership(t *testing.T) {
	h := newHarness(t)
	ngo2 := h.token("ngo2@local.test")
	// demo-wish-01 belongs to demo-ngo-1.
	for _, tc := range []struct{ method, path, body string }{
		{"GET", "/ngo/wishes/demo-wish-01", ""},
		{"PUT", "/wishes/demo-wish-01/review", `{"city":"Pune"}`},
		{"POST", "/wishes/demo-wish-01/approve", ""},
		{"POST", "/wishes/demo-wish-01/reject", `{"reason":"other"}`},
		{"PATCH", "/wishes/demo-wish-04/status", `{"status":"GiftReceived"}`},
	} {
		res := h.do(tc.method, tc.path, ngo2, tc.body)
		if res.status < 400 || res.status >= 500 {
			t.Errorf("%s %s by another NGO: %d %s", tc.method, tc.path, res.status, res.body)
		}
	}
	if w := h.store.wishes["demo-wish-01"]; w.Status != "PendingReview" || w.City != "Siliguri" {
		t.Errorf("another NGO changed the wish: %+v", w)
	}
	list := h.do("GET", "/ngo/wishes", ngo2, "")
	if strings.Contains(list.body, "demo-wish-01") || !strings.Contains(list.body, "demo-wish-05") {
		t.Errorf("NGO list crosses NGOs: %s", list.body)
	}
	ngo1 := h.token("ngo1@local.test")
	if res := h.do("POST", "/wishes/demo-wish-01/approve", ngo1, ""); res.status != 200 {
		t.Errorf("owner approve: %d %s", res.status, res.body)
	}
}

func TestPublicViewsHidePrivateFields(t *testing.T) {
	h := newHarness(t)
	for _, path := range []string{"/wishes/demo-wish-03", "/wishes", "/wishes/demo-wish-04"} {
		res := h.do("GET", path, "", "")
		for _, private := range []string{"originalImageKey", "letters/", "donorId", "demo-donor-0000", "ngoId", "Sample Road", "@local.test"} {
			if strings.Contains(res.body, private) {
				t.Errorf("%s leaks %q: %s", path, private, res.body)
			}
		}
	}
	if res := h.do("GET", "/wishes/demo-wish-01", "", ""); res.status != 404 {
		t.Errorf("PendingReview wish is public: %d", res.status)
	}
}

func TestClaimFlowThroughLocalServer(t *testing.T) {
	h := newHarness(t)
	first := h.token("donor2@local.test")
	res := h.do("POST", "/wishes/demo-wish-03/claim", first, "")
	if res.status != 200 || !strings.Contains(res.body, `"emailSent":true`) {
		t.Fatalf("claim: %d %s", res.status, res.body)
	}
	if _, ok := h.store.donors["demo-donor-0001"]; !ok {
		t.Error("first claim did not create the second donor")
	}
	if len(h.mailer.sent) != 1 || h.mailer.sent[0].To != "donor2@local.test" {
		t.Errorf("mail %+v", h.mailer.sent)
	}
	other := h.token("donor@local.test")
	if res := h.do("POST", "/wishes/demo-wish-03/claim", other, ""); res.status != 409 {
		t.Errorf("second claim: %d %s", res.status, res.body)
	}
}

func TestMailFailureIsReportedWithoutPersonalData(t *testing.T) {
	h := newHarness(t)
	h.mailer.err = io.ErrUnexpectedEOF
	tok := h.token("donor2@local.test")
	res := h.do("POST", "/wishes/demo-wish-03/claim", tok, "")
	if res.status != 200 || !strings.Contains(res.body, `"emailSent":false`) {
		t.Fatalf("claim with mail down: %d %s", res.status, res.body)
	}
	if !strings.Contains(h.logs.String(), "unexpected EOF") {
		t.Errorf("mail failure not logged: %s", h.logs.String())
	}
	for _, secret := range []string{"donor2@local.test", "Sample Road", tok} {
		if strings.Contains(h.logs.String(), secret) {
			t.Errorf("log contains %q", secret)
		}
	}
}

func TestUploadFormIsSignedForThePublicEndpoint(t *testing.T) {
	h := newHarness(t)
	res := h.do("POST", "/upload-url", h.token("ngo1@local.test"), `{"contentType":"image/png"}`)
	if res.status != 200 {
		t.Fatalf("%d %s", res.status, res.body)
	}
	var out struct {
		Data struct {
			UploadURL string            `json:"uploadUrl"`
			Fields    map[string]string `json:"fields"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(res.body), &out); err != nil {
		t.Fatal(err)
	}
	if out.Data.UploadURL != h.cfg.S3PublicEndpoint+"/"+h.cfg.LettersBucket {
		t.Errorf("upload URL %q", out.Data.UploadURL)
	}
	if out.Data.Fields["policy"] == "" || out.Data.Fields["X-Amz-Signature"] == "" || !strings.HasPrefix(out.Data.Fields["key"], "letters/demo-ngo-1/") {
		t.Errorf("fields %v", out.Data.Fields)
	}
}

func TestLocalSessionEndpoints(t *testing.T) {
	h := newHarness(t)
	res := h.do("POST", "/__local/session", "", `{"email":"NGO3@local.test"}`, "Origin", h.cfg.WebOrigin)
	if res.status != 200 {
		t.Fatalf("create: %d %s", res.status, res.body)
	}
	var s sessionResponse
	if err := json.Unmarshal([]byte(res.body), &s); err != nil {
		t.Fatal(err)
	}
	if s.Sub != "local-ngo-staff-3" || s.NGOID != "demo-ngo-3" || len(s.Groups) != 1 || s.Groups[0] != "ngo" || !strings.HasPrefix(s.IDToken, "local.") {
		t.Errorf("session %+v", s)
	}
	if got := h.do("GET", "/__local/session", s.IDToken, ""); got.status != 200 || !strings.Contains(got.body, "demo-ngo-3") {
		t.Errorf("get: %d %s", got.status, got.body)
	}
	for name, tc := range map[string]struct {
		body, origin string
		status       int
	}{
		"unknown email":  {`{"email":"someone@example.com"}`, "", 401},
		"other origin":   {`{"email":"donor@local.test"}`, "https://evil.example", 403},
		"malformed body": {`{"email":`, "", 400},
	} {
		if got := h.do("POST", "/__local/session", "", tc.body, "Origin", tc.origin); got.status != tc.status {
			t.Errorf("%s: %d %s", name, got.status, got.body)
		}
	}
}

func TestLocalCDN(t *testing.T) {
	h := newHarness(t)
	res := h.do("GET", "/cdn/wishes/demo-01.png", "", "")
	if res.status != 200 || res.header.Get("Content-Type") != "image/png" || res.header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("%d %v", res.status, res.header)
	}
	for _, path := range []string{
		"/cdn/wishes/missing.png",
		"/cdn/letters/demo-ngo-1/demo-01.png",
		"/cdn/wishes/../letters/demo-ngo-1/demo-01.png",
		"/cdn/wishes/%2e%2e/letters/x.png",
		"/cdn/wishes/a%00b.png",
		"/cdn/thank-you/",
		"/cdn/other/demo-01.png",
	} {
		if got := h.do("GET", path, "", ""); got.status != 404 {
			t.Errorf("%s: %d", path, got.status)
		}
	}
	for _, b := range h.bucket.asked {
		if b != h.cfg.RedactedBucket {
			t.Errorf("CDN read bucket %q", b)
		}
	}
}

func TestPreflight(t *testing.T) {
	h := newHarness(t)
	res := h.do("OPTIONS", "/wishes/demo-wish-03/claim", "", "")
	if res.status != 204 || res.header.Get("Access-Control-Allow-Origin") != h.cfg.WebOrigin {
		t.Errorf("%d %v", res.status, res.header)
	}
}
