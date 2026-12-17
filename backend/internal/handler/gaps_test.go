package handler_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"

	"github.com/Cheetos-gif/wish-tree/backend/internal/store"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

func TestRejectWishDeletesLetterAndHidesIt(t *testing.T) {
	const redactedKey = "wishes/w1.jpg"
	tests := []struct {
		name        string
		imageURL    string
		deleteErr   error
		wantRemoved []string // keys deleted from the redacted bucket
	}{
		{"letter and redacted image deleted", cdn + "/" + redactedKey, nil, []string{redactedKey}},
		{"delete fails, rejection stands", cdn + "/" + redactedKey, errors.New("s3 down"), nil},
		{"image on another host is left alone", "https://elsewhere.example.net/" + redactedKey, nil, nil},
		{"lookalike host is left alone", cdn + ".evil.example/" + redactedKey, nil, nil},
		{"no redacted image", "", nil, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			e.letters.deleteErr = tt.deleteErr
			e.s3.deleteErr = tt.deleteErr
			e.seedWish("w1", wish.PendingReview, func(item map[string]any) {
				if tt.imageURL == "" {
					delete(item, "redactedImageUrl")
				} else {
					item["redactedImageUrl"] = tt.imageURL
				}
			})
			res := call(t, e.api.RejectWish, with(ngoReq(ngoA), "w1", `{"reason":"notAWish"}`))
			if res.StatusCode != http.StatusOK || !strings.Contains(res.Body, `"rejectReason":"notAWish"`) {
				t.Fatalf("reject: %d %s", res.StatusCode, res.Body)
			}
			if tt.deleteErr == nil && (len(e.letters.deleted) != 1 || e.letters.deleted[0] != secretKey) {
				t.Errorf("deleted = %v", e.letters.deleted)
			}
			if !reflect.DeepEqual(e.s3.deleted, tt.wantRemoved) {
				t.Errorf("redacted deleted = %v, want %v", e.s3.deleted, tt.wantRemoved)
			}
			if _, ok := e.db.item("Wishes", "w1")["redactedImageUrl"]; ok {
				t.Error("rejected wish still has redactedImageUrl")
			}
			if strings.Contains(res.Body, "redactedImageUrl") {
				t.Error("response still carries redactedImageUrl")
			}
			if strings.Contains(res.Body, secretKey) {
				t.Error("response leaks the letter key")
			}
			// A rejected wish is never public and can't be claimed.
			if res := call(t, e.api.GetWish, with(anonReq(), "w1", "")); res.StatusCode != http.StatusNotFound {
				t.Errorf("public get: %d", res.StatusCode)
			}
			if res := call(t, e.api.ClaimWish, with(donorReq(), "w1", "")); res.StatusCode != http.StatusNotFound {
				t.Errorf("claim: %d", res.StatusCode)
			}
		})
	}
}

func TestListWishesRejectsPrivateStatuses(t *testing.T) {
	for _, status := range []string{"PendingReview", "Rejected"} {
		t.Run(status, func(t *testing.T) {
			e := newEnv(t)
			req := anonReq()
			req.QueryStringParameters = map[string]string{"status": status}
			if res := call(t, e.api.ListWishes, req); res.StatusCode != http.StatusBadRequest {
				t.Errorf("status = %d", res.StatusCode)
			}
		})
	}
}

func TestGetNGOWish(t *testing.T) {
	tests := []struct {
		name       string
		status     wish.Status
		caller     string
		wantCode   int
		wantLetter bool
	}{
		{"in review, with letter", wish.PendingReview, ngoA, http.StatusOK, true},
		{"open, with letter", wish.Open, ngoA, http.StatusOK, true},
		{"rejected, letter gone", wish.Rejected, ngoA, http.StatusOK, false},
		{"another NGO", wish.PendingReview, ngoB, http.StatusForbidden, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			e.seedWish("w1", tt.status, withDonor)
			res := call(t, e.api.GetNGOWish, with(ngoReq(tt.caller), "w1", ""))
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if tt.wantCode != http.StatusOK {
				return
			}
			if got := strings.Contains(res.Body, `"originalLetterUrl":"https://letters-bucket.s3.example.com/`); got != tt.wantLetter {
				t.Errorf("letter url present = %v: %s", got, res.Body)
			}
			if res.Headers["Cache-Control"] != "no-store" {
				t.Errorf("Cache-Control = %q", res.Headers["Cache-Control"])
			}
			for _, s := range []string{`"originalImageKey"`, secretName, secretSchool, secretAddress, donorSub} {
				if strings.Contains(res.Body, s) {
					t.Errorf("response leaks %q", s)
				}
			}
		})
	}
	e := newEnv(t)
	if res := call(t, e.api.GetNGOWish, with(donorReq(), "w1", "")); res.StatusCode != http.StatusForbidden {
		t.Errorf("donor: %d", res.StatusCode)
	}
	if res := call(t, e.api.GetNGOWish, with(ngoReq(ngoA), "missing", "")); res.StatusCode != http.StatusNotFound {
		t.Errorf("missing: %d", res.StatusCode)
	}
}

func TestListMyWishes(t *testing.T) {
	e := newEnv(t)
	e.seedWish("w1", wish.Claimed, withDonor, func(m map[string]any) { m["claimedAt"] = "2026-12-18T09:00:00Z" })
	e.db.queryFn = func(*dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
		return &dynamodb.QueryOutput{Items: []map[string]types.AttributeValue{e.db.item("Wishes", "w1")}}, nil
	}
	res := call(t, e.api.ListMyWishes, donorReq())
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d (%s)", res.StatusCode, res.Body)
	}
	q := e.db.queries[0]
	if *q.IndexName != store.DonorClaimedIndex || q.ScanIndexForward == nil || *q.ScanIndexForward {
		t.Errorf("query index %s, forward %v", *q.IndexName, q.ScanIndexForward)
	}
	var donorKey string
	for _, v := range q.ExpressionAttributeValues {
		donorKey = v.(*types.AttributeValueMemberS).Value
	}
	if donorKey != donorSub {
		t.Errorf("queried donor %q, want the caller", donorKey)
	}
	if !strings.Contains(res.Body, `"wishId":"w1"`) || !strings.Contains(res.Body, `"claimedAt":"2026-12-18T09:00:00Z"`) {
		t.Errorf("body %s", res.Body)
	}
	for _, s := range []string{secretKey, `"donorId"`, donorSub, secretName, secretSchool, secretAddress} {
		if strings.Contains(res.Body, s) {
			t.Errorf("response leaks %q", s)
		}
	}
	if res := call(t, e.api.ListMyWishes, ngoReq(ngoA)); res.StatusCode != http.StatusForbidden {
		t.Errorf("ngo caller: %d", res.StatusCode)
	}
	if res := call(t, e.api.ListMyWishes, anonReq()); res.StatusCode != http.StatusUnauthorized {
		t.Errorf("anonymous: %d", res.StatusCode)
	}
	bad := donorReq()
	bad.QueryStringParameters = map[string]string{"limit": "99"}
	if res := call(t, e.api.ListMyWishes, bad); res.StatusCode != http.StatusBadRequest {
		t.Errorf("bad limit: %d", res.StatusCode)
	}
}

func TestGetMyWish(t *testing.T) {
	tests := []struct {
		name        string
		donor       string
		address     string
		wantCode    int
		wantDropOff bool
	}{
		{"own wish with drop-off", donorSub, "1 Hill Road, Siliguri", http.StatusOK, true},
		{"own wish, no address yet", donorSub, "", http.StatusOK, false},
		{"someone else's wish", "donor-2", "1 Hill Road, Siliguri", http.StatusNotFound, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			e.db.put("NGOs", wish.NGO{NGOID: ngoA, Name: "Hope Home", City: "Siliguri", Address: tt.address})
			e.seedWish("w1", wish.GiftReceived, func(m map[string]any) {
				m["donorId"] = tt.donor
				m["claimedAt"] = "2026-12-18T09:00:00Z"
				m["giftReceivedAt"] = "2026-12-19T09:00:00Z"
			})
			res := call(t, e.api.GetMyWish, with(donorReq(), "w1", ""))
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (%s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if tt.wantCode != http.StatusOK {
				return
			}
			if got := strings.Contains(res.Body, `"dropOff":{`); got != tt.wantDropOff {
				t.Errorf("dropOff present = %v: %s", got, res.Body)
			}
			if !strings.Contains(res.Body, `"giftReceivedAt"`) {
				t.Errorf("no progress dates: %s", res.Body)
			}
			if strings.Contains(res.Body, "hope@example.org") || strings.Contains(res.Body, secretKey) {
				t.Errorf("response leaks private data: %s", res.Body)
			}
		})
	}
	e := newEnv(t)
	e.seedWish("w1", wish.Open)
	if res := call(t, e.api.GetMyWish, with(donorReq(), "w1", "")); res.StatusCode != http.StatusNotFound {
		t.Errorf("unclaimed wish: %d", res.StatusCode)
	}
}

func TestSaveProfileEmailsDonorsOfClaimedWishes(t *testing.T) {
	tests := []struct {
		name       string
		oldAddress string // empty: no address yet
		newAddress string
		wantEmails int
	}{
		{"address added after a claim", "", "5 New Road", 1},
		{"address changed", "1 Hill Road, Siliguri", "5 New Road", 1},
		{"address unchanged", "1 Hill Road, Siliguri", "1 Hill Road, Siliguri", 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			e.db.put("NGOs", wish.NGO{NGOID: ngoA, Name: "Hope Home", City: "Siliguri", Address: tt.oldAddress})
			e.db.put("Donors", wish.Donor{DonorID: donorSub, Name: "Asha", Email: donorEmail})
			e.seedWish("w1", wish.Claimed, withDonor)
			e.seedWish("w2", wish.Claimed) // claimed before donorId existed: skipped
			e.db.queryFn = func(in *dynamodb.QueryInput) (*dynamodb.QueryOutput, error) {
				if *in.IndexName != store.NGOStatusIndex {
					t.Errorf("index %s", *in.IndexName)
				}
				return &dynamodb.QueryOutput{Items: []map[string]types.AttributeValue{
					e.db.item("Wishes", "w1"), e.db.item("Wishes", "w2"),
				}}, nil
			}
			body := `{"name":"Hope Home","city":"Siliguri","address":"` + tt.newAddress + `"}`
			res := call(t, e.api.PutNGOProfile, with(ngoReq(ngoA), "", body))
			if res.StatusCode != http.StatusOK {
				t.Fatalf("status = %d (%s)", res.StatusCode, res.Body)
			}
			var out struct {
				NotifiedDonors int `json:"notifiedDonors"`
			}
			if err := json.Unmarshal([]byte(res.Body), &out); err != nil {
				t.Fatal(err)
			}
			if out.NotifiedDonors != tt.wantEmails || e.ses.count() != tt.wantEmails {
				t.Fatalf("notified %d, sent %d, want %d", out.NotifiedDonors, e.ses.count(), tt.wantEmails)
			}
			if tt.wantEmails > 0 {
				text := e.ses.lastText()
				if !strings.Contains(text, tt.newAddress) || !strings.Contains(text, "w1") {
					t.Errorf("email %q", text)
				}
			}
		})
	}
}

func TestSaveProfileEmailFailureKeepsSave(t *testing.T) {
	e := newEnv(t)
	e.db.put("NGOs", wish.NGO{NGOID: ngoA, Name: "Hope Home", City: "Siliguri"})
	e.db.queryFn = func(*dynamodb.QueryInput) (*dynamodb.QueryOutput, error) { return nil, errors.New("throttled") }
	res := call(t, e.api.PutNGOProfile, with(ngoReq(ngoA), "", `{"name":"Hope Home","city":"Siliguri","address":"5 New Road"}`))
	if res.StatusCode != http.StatusOK || !strings.Contains(res.Body, `"notifiedDonors":0`) {
		t.Fatalf("status = %d (%s)", res.StatusCode, res.Body)
	}
}
