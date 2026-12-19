package handler_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/aws/aws-lambda-go/events"

	"github.com/Cheetos-gif/wish-tree/backend/internal/api"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// memPush is an in-memory push store, queue and sender.
type memPush struct {
	mu     sync.Mutex
	subs   map[string]wish.PushSubscription // userId/subscriptionId
	events []wish.PushEvent
	sent   map[string][]byte // endpoint -> payload
	gone   map[string]bool   // endpoints the push service no longer knows
	staff  map[string]bool   // users still NGO staff (of any NGO, for these tests)
	cogErr error
}

func newMemPush() *memPush {
	return &memPush{subs: map[string]wish.PushSubscription{}, sent: map[string][]byte{}, gone: map[string]bool{}, staff: map[string]bool{}}
}

func (m *memPush) IsNGOStaff(_ context.Context, userID, _ string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.staff[userID], m.cogErr
}

func (m *memPush) PutPushSubscription(_ context.Context, p wish.PushSubscription) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.subs[p.UserID+"/"+p.SubscriptionID] = p
	return nil
}

func (m *memPush) DeletePushSubscription(_ context.Context, userID, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.subs, userID+"/"+id)
	return nil
}

func (m *memPush) list(match func(wish.PushSubscription) bool) []wish.PushSubscription {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []wish.PushSubscription
	for _, p := range m.subs {
		if match(p) {
			out = append(out, p)
		}
	}
	return out
}

func (m *memPush) ListPushSubscriptions(_ context.Context, userID string) ([]wish.PushSubscription, error) {
	return m.list(func(p wish.PushSubscription) bool { return p.UserID == userID }), nil
}

func (m *memPush) ListNGOPushSubscriptions(_ context.Context, ngoID string) ([]wish.PushSubscription, error) {
	return m.list(func(p wish.PushSubscription) bool { return p.NGOID == ngoID }), nil
}

func (m *memPush) Enqueue(_ context.Context, ev wish.PushEvent) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.events = append(m.events, ev)
	return nil
}

func (m *memPush) Send(_ context.Context, sub wish.PushSubscription, payload []byte) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.gone[sub.Endpoint] {
		return true, nil
	}
	m.sent[sub.Endpoint] = payload
	return false, nil
}

const vapidPublic = "BPublicKeyForTests"

func pushEnv(t *testing.T) (*env, *memPush) {
	t.Helper()
	m := newMemPush()
	return newEnv(t, wish.WithPush(wish.Push{PublicKey: vapidPublic, Store: m, Queue: m, Sender: m, Members: m})), m
}

var (
	testP256dh = base64.RawURLEncoding.EncodeToString(append([]byte{4}, make([]byte, 64)...))
	testAuth   = base64.RawURLEncoding.EncodeToString(make([]byte, 16))
)

func subBody(endpoint, kinds string) string {
	return `{"endpoint":"` + endpoint + `","keys":{"p256dh":"` + testP256dh + `","auth":"` + testAuth +
		`"},"kinds":[` + kinds + `],"language":"hi"}`
}

func TestGetPushConfig(t *testing.T) {
	off := call(t, newEnv(t).api.GetPushConfig, anonReq())
	if off.StatusCode != http.StatusOK || off.Body != `{"data":{"enabled":false}}` {
		t.Errorf("off: %d %s", off.StatusCode, off.Body)
	}
	e, _ := pushEnv(t)
	on := call(t, e.api.GetPushConfig, anonReq())
	if on.Body != `{"data":{"enabled":true,"publicKey":"`+vapidPublic+`"}}` {
		t.Errorf("on: %s", on.Body)
	}
}

func TestSavePushSubscription(t *testing.T) {
	const fcm = "https://fcm.googleapis.com/fcm/send/abc"
	tests := []struct {
		name     string
		req      events.APIGatewayProxyRequest
		body     string
		wantCode int
	}{
		{"donor", donorReq(), subBody(fcm, `"giftReceived","delivered"`), http.StatusOK},
		{"ngo staff", ngoReq(ngoA), subBody("https://updates.push.services.mozilla.com/wpush/v2/x", `"letterReady"`), http.StatusOK},
		{"no kinds", donorReq(), subBody(fcm, ``), http.StatusOK},
		{"donor picks an ngo kind", donorReq(), subBody(fcm, `"letterReady"`), http.StatusBadRequest},
		{"ngo picks a donor kind", ngoReq(ngoA), subBody(fcm, `"delivered"`), http.StatusBadRequest},
		{"unknown host", donorReq(), subBody("https://evil.example.com/push", ``), http.StatusBadRequest},
		{"look-alike host", donorReq(), subBody("https://fcm.googleapis.com.evil.example/x", ``), http.StatusBadRequest},
		{"plain http", donorReq(), subBody("http://fcm.googleapis.com/x", ``), http.StatusBadRequest},
		{"port", donorReq(), subBody("https://fcm.googleapis.com:8443/x", ``), http.StatusBadRequest},
		{"short key", donorReq(), strings.Replace(subBody(fcm, ``), testAuth, "AAAA", 1), http.StatusBadRequest},
		{"unknown field", donorReq(), strings.Replace(subBody(fcm, ``), `"language"`, `"x":1,"language"`, 1), http.StatusBadRequest},
		{"signed out", anonReq(), subBody(fcm, ``), http.StatusUnauthorized},
		{"ngo without an ngo", ngoReq(""), subBody(fcm, ``), http.StatusForbidden},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e, m := pushEnv(t)
			res := call(t, e.api.SavePushSubscription, with(tt.req, "", tt.body))
			if res.StatusCode != tt.wantCode {
				t.Fatalf("status = %d, want %d (body %s)", res.StatusCode, tt.wantCode, res.Body)
			}
			if tt.wantCode != http.StatusOK {
				if len(m.subs) != 0 {
					t.Error("a rejected subscription was stored")
				}
				return
			}
			var body api.PushSubscriptionResponse
			if err := json.Unmarshal([]byte(res.Body), &body); err != nil {
				t.Fatal(err)
			}
			if !regexp.MustCompile(`^[a-f0-9]{32}$`).MatchString(body.Data.SubscriptionId) || body.Data.Language != api.Hi {
				t.Errorf("body %s", res.Body)
			}
			if strings.Contains(res.Body, "endpoint") || strings.Contains(res.Body, testAuth) {
				t.Error("the response echoes the endpoint or keys")
			}
			if len(m.subs) != 1 {
				t.Fatalf("stored %d subscriptions", len(m.subs))
			}
			for _, s := range m.subs {
				if wantNGO := tt.name == "ngo staff"; (s.NGOID == ngoA) != wantNGO {
					t.Errorf("ngoId = %q", s.NGOID)
				}
			}
		})
	}
}

func TestSavePushSubscriptionReplacesAndCaps(t *testing.T) {
	e, m := pushEnv(t)
	save := func(endpoint string) int {
		return call(t, e.api.SavePushSubscription, with(donorReq(), "", subBody(endpoint, `"delivered"`))).StatusCode
	}
	for i := range wish.MaxPushDevices {
		if code := save("https://fcm.googleapis.com/fcm/send/" + string(rune('a'+i))); code != http.StatusOK {
			t.Fatalf("device %d: %d", i, code)
		}
	}
	if code := save("https://fcm.googleapis.com/fcm/send/a"); code != http.StatusOK || len(m.subs) != wish.MaxPushDevices {
		t.Errorf("replacing a device: %d, %d stored", code, len(m.subs))
	}
	if code := save("https://fcm.googleapis.com/fcm/send/new"); code != http.StatusConflict {
		t.Errorf("device over the cap: %d", code)
	}
}

func TestPushOff(t *testing.T) {
	e := newEnv(t)
	if res := call(t, e.api.SavePushSubscription, with(donorReq(), "", subBody("https://fcm.googleapis.com/x", ``))); res.StatusCode != http.StatusConflict {
		t.Errorf("save: %d", res.StatusCode)
	}
	if res := call(t, e.api.SendTestPush, donorReq()); res.StatusCode != http.StatusConflict {
		t.Errorf("test: %d", res.StatusCode)
	}
	del := donorReq()
	del.PathParameters = map[string]string{"subscriptionId": strings.Repeat("a", 32)}
	if res := call(t, e.api.DeletePushSubscription, del); res.StatusCode != http.StatusNoContent {
		t.Errorf("delete: %d", res.StatusCode)
	}
	// A claim still works with push off.
	e.seedWish("w1", wish.Open)
	if res := call(t, e.api.ClaimWish, with(donorReq(), "w1", "")); res.StatusCode != http.StatusOK {
		t.Errorf("claim: %d", res.StatusCode)
	}
}

func TestDeletePushSubscription(t *testing.T) {
	e, m := pushEnv(t)
	call(t, e.api.SavePushSubscription, with(donorReq(), "", subBody("https://fcm.googleapis.com/x", ``)))
	var id string
	for _, s := range m.subs {
		id = s.SubscriptionID
	}
	req := func(base events.APIGatewayProxyRequest, id string) events.APIGatewayProxyRequest {
		base.PathParameters = map[string]string{"subscriptionId": id}
		return base
	}
	if res := call(t, e.api.DeletePushSubscription, req(donorReq(), "../x")); res.StatusCode != http.StatusBadRequest {
		t.Errorf("bad id: %d", res.StatusCode)
	}
	if res := call(t, e.api.DeletePushSubscription, req(anonReq(), id)); res.StatusCode != http.StatusUnauthorized {
		t.Errorf("signed out: %d", res.StatusCode)
	}
	// Another user's id deletes nothing: the key includes the caller.
	if call(t, e.api.DeletePushSubscription, req(ngoReq(ngoA), id)); len(m.subs) != 1 {
		t.Error("another user deleted the subscription")
	}
	res := call(t, e.api.DeletePushSubscription, req(donorReq(), id))
	if res.StatusCode != http.StatusNoContent || res.Body != "" || len(m.subs) != 0 {
		t.Errorf("delete: %d %q, %d left", res.StatusCode, res.Body, len(m.subs))
	}
}

func TestPushTriggers(t *testing.T) {
	e, m := pushEnv(t)
	e.seedWish("w1", wish.Open)
	call(t, e.api.ClaimWish, with(donorReq(), "w1", ""))
	call(t, e.api.UpdateStatus, with(ngoReq(ngoA), "w1", `{"status":"GiftReceived"}`))
	call(t, e.api.SendTestPush, donorReq())
	want := []wish.PushEvent{
		{Kind: api.PushKindWishClaimed, NGOID: ngoA, WishID: "w1"},
		{Kind: api.PushKindGiftReceived, UserID: donorSub, WishID: "w1"},
		{Kind: wish.PushKindTest, UserID: donorSub},
	}
	if len(m.events) != len(want) {
		t.Fatalf("events %+v", m.events)
	}
	for i := range want {
		if m.events[i] != want[i] {
			t.Errorf("event %d = %+v, want %+v", i, m.events[i], want[i])
		}
	}
}

func TestSendPushNotifications(t *testing.T) {
	e, m := pushEnv(t)
	subs := []wish.PushSubscription{
		{UserID: "staff-1", SubscriptionID: "1", NGOID: ngoA, Endpoint: "https://a", Language: "hi", Kinds: []api.PushKind{api.PushKindLetterReady}},
		{UserID: "staff-2", SubscriptionID: "2", NGOID: ngoA, Endpoint: "https://b", Language: "en", Kinds: []api.PushKind{api.PushKindWishClaimed}},
		{UserID: "staff-3", SubscriptionID: "3", NGOID: ngoA, Endpoint: "https://gone", Language: "en", Kinds: []api.PushKind{api.PushKindLetterReady}},
		{UserID: "staff-4", SubscriptionID: "4", NGOID: ngoB, Endpoint: "https://other-ngo", Language: "en", Kinds: []api.PushKind{api.PushKindLetterReady}},
		{UserID: "former", SubscriptionID: "5", NGOID: ngoA, Endpoint: "https://former", Language: "en", Kinds: []api.PushKind{api.PushKindLetterReady}},
	}
	for _, s := range subs {
		_ = m.PutPushSubscription(context.Background(), s)
		m.staff[s.UserID] = s.UserID != "former"
	}
	m.gone["https://gone"] = true
	msg := func(id string, ev any) events.SQSMessage {
		b, _ := json.Marshal(ev)
		return events.SQSMessage{MessageId: id, Body: string(b)}
	}
	res, err := e.api.SendPushNotifications(context.Background(), events.SQSEvent{Records: []events.SQSMessage{
		msg("ok", wish.PushEvent{Kind: api.PushKindLetterReady, NGOID: ngoA, WishID: "w1"}),
		msg("unknown", wish.PushEvent{Kind: "nope"}),
		{MessageId: "bad", Body: "{"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.BatchItemFailures) != 2 {
		t.Errorf("failures %+v", res.BatchItemFailures)
	}
	if len(m.sent) != 1 {
		t.Fatalf("sent to %v", m.sent)
	}
	var p struct{ Title, Body, URL, Tag string }
	if err := json.Unmarshal(m.sent["https://a"], &p); err != nil {
		t.Fatal(err)
	}
	if p.URL != "/ngo/wishes/w1/review" || p.Tag != "letterReady:w1" || !strings.Contains(p.Title, "चिट्ठी") {
		t.Errorf("payload %+v", p)
	}
	if _, ok := m.subs["staff-3/3"]; ok {
		t.Error("the gone subscription was kept")
	}
	if _, ok := m.subs["former/5"]; ok {
		t.Error("the subscription of someone removed from the NGO was kept")
	}

	// A failed membership check retries the event before anything is sent.
	m.cogErr = errors.New("cognito throttled")
	clear(m.sent)
	res, _ = e.api.SendPushNotifications(context.Background(), events.SQSEvent{Records: []events.SQSMessage{
		msg("retry", wish.PushEvent{Kind: api.PushKindLetterReady, NGOID: ngoA, WishID: "w2"}),
	}})
	if len(res.BatchItemFailures) != 1 || len(m.sent) != 0 {
		t.Errorf("failures %+v, sent %v", res.BatchItemFailures, m.sent)
	}
}

// A lookup failure is returned so SQS retries the event.
type failingPushStore struct{ *memPush }

func (failingPushStore) ListNGOPushSubscriptions(context.Context, string) ([]wish.PushSubscription, error) {
	return nil, errors.New("throttled")
}

func TestSendPushNotificationsRetriesLookupErrors(t *testing.T) {
	m := newMemPush()
	e := newEnv(t, wish.WithPush(wish.Push{PublicKey: vapidPublic, Store: failingPushStore{m}, Sender: m}))
	b, _ := json.Marshal(wish.PushEvent{Kind: api.PushKindWishClaimed, NGOID: ngoA, WishID: "w1"})
	res, _ := e.api.SendPushNotifications(context.Background(), events.SQSEvent{Records: []events.SQSMessage{{MessageId: "m1", Body: string(b)}}})
	if len(res.BatchItemFailures) != 1 {
		t.Errorf("failures %+v", res.BatchItemFailures)
	}
}
