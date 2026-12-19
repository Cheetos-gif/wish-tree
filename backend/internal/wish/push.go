package wish

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/Cheetos-gif/wish-tree/backend/internal/api"
)

// Push notifications. A payload goes through a third-party push service, so it carries a
// generic line and a link into the app: no child text, names or addresses.

// PushKindTest is the test notification. Users don't choose it: it always goes out.
const PushKindTest api.PushKind = "test"

// MaxPushDevices bounds one account's subscriptions.
const MaxPushDevices = 10

// pushKindsFor says which kinds each group may choose.
var (
	ngoPushKinds   = []api.PushKind{api.PushKindLetterReady, api.PushKindWishClaimed}
	donorPushKinds = []api.PushKind{api.PushKindGiftReceived, api.PushKindDelivered}
)

// pushServiceHosts are the browser push services a subscription may point at, so the worker
// never sends requests to an arbitrary host. A subdomain of one of them also matches.
var pushServiceHosts = []string{
	"fcm.googleapis.com",        // Chrome, Android, Opera, Samsung Internet
	"push.services.mozilla.com", // Firefox
	"push.apple.com",            // Safari
	"notify.windows.com",        // Edge
	"android.googleapis.com",    // older Chrome
}

// PushEvent asks the worker to notify one NGO's staff or one user. It holds ids only.
type PushEvent struct {
	Kind   api.PushKind `json:"kind"`
	NGOID  string       `json:"ngoId,omitempty"`  // letterReady, wishClaimed
	UserID string       `json:"userId,omitempty"` // giftReceived, delivered (the donor), test
	WishID string       `json:"wishId,omitempty"`
}

// PushSubscription is one browser of one user.
type PushSubscription struct {
	UserID         string         `dynamodbav:"userId"`
	SubscriptionID string         `dynamodbav:"subscriptionId"`
	NGOID          string         `dynamodbav:"ngoId,omitempty"` // set for NGO staff: the ngoId-index key
	Endpoint       string         `dynamodbav:"endpoint"`
	P256dh         string         `dynamodbav:"p256dh"`
	Auth           string         `dynamodbav:"auth"`
	Kinds          []api.PushKind `dynamodbav:"kinds"`
	Language       string         `dynamodbav:"language"`
	CreatedAt      string         `dynamodbav:"createdAt"`
	UpdatedAt      string         `dynamodbav:"updatedAt"`
}

// PushStore keeps the subscriptions.
type PushStore interface {
	PutPushSubscription(ctx context.Context, p PushSubscription) error
	DeletePushSubscription(ctx context.Context, userID, subscriptionID string) error
	ListPushSubscriptions(ctx context.Context, userID string) ([]PushSubscription, error)
	ListNGOPushSubscriptions(ctx context.Context, ngoID string) ([]PushSubscription, error)
}

// PushQueue hands push events to the worker.
type PushQueue interface {
	Enqueue(ctx context.Context, ev PushEvent) error
}

// PushSender delivers one payload to one browser. gone is true when the push service says
// the subscription no longer exists (404 or 410): it should then be deleted.
type PushSender interface {
	Send(ctx context.Context, sub PushSubscription, payload []byte) (gone bool, err error)
}

// NGOMembers says whether a user is still NGO staff of one NGO: in the ngo group with that
// custom:ngoId, the rule the API applies. A subscription keeps the ngoId it was saved with, so
// the worker asks again before every NGO notification.
type NGOMembers interface {
	IsNGOStaff(ctx context.Context, userID, ngoID string) (bool, error)
}

// Push wires push notifications. Push is off when PublicKey is empty. The API Lambdas need
// Store and Queue; the worker needs Store and Sender.
type Push struct {
	PublicKey string
	Store     PushStore
	Queue     PushQueue
	Sender    PushSender
	Members   NGOMembers // worker only: needed for NGO kinds
}

// WithPush turns on push notifications.
func WithPush(p Push) Option { return func(s *Service) { s.push = p } }

// PushUser is the signed-in caller, from the token claims.
type PushUser struct {
	ID    string
	NGOID string // custom:ngoId, for NGO staff
	NGO   bool
	Donor bool
}

func (s *Service) pushEnabled() bool { return s.push.PublicKey != "" && s.push.Store != nil }

var errPushOff = &StateError{Msg: "Push notifications aren't set up on this server"}

// PushConfig says whether push is on, and the VAPID public key for the browser.
func (s *Service) PushConfig() (bool, string) {
	if !s.pushEnabled() {
		return false, ""
	}
	return true, s.push.PublicKey
}

// SavePushSubscription creates or replaces the caller's subscription for one browser.
func (s *Service) SavePushSubscription(ctx context.Context, u PushUser, in api.PushSubscriptionInput) (*PushSubscription, error) {
	if !s.pushEnabled() {
		return nil, errPushOff
	}
	if err := checkPushEndpoint(in.Endpoint); err != nil {
		return nil, err
	}
	if err := checkPushKey("keys.p256dh", in.Keys.P256dh, 65); err != nil {
		return nil, err
	}
	if err := checkPushKey("keys.auth", in.Keys.Auth, 16); err != nil {
		return nil, err
	}
	if in.Language != "en" && in.Language != "hi" {
		return nil, Invalid("language", "must be en or hi")
	}
	allowed := []api.PushKind{}
	if u.NGO && u.NGOID != "" {
		allowed = append(allowed, ngoPushKinds...)
	}
	if u.Donor {
		allowed = append(allowed, donorPushKinds...)
	}
	kinds := []api.PushKind{}
	for _, k := range in.Kinds {
		if !slices.Contains(allowed, k) {
			return nil, Invalid("kinds", fmt.Sprintf("%s is not available to this account", k))
		}
		if !slices.Contains(kinds, k) {
			kinds = append(kinds, k)
		}
	}

	sum := sha256.Sum256([]byte(in.Endpoint))
	id := hex.EncodeToString(sum[:16])
	existing, err := s.push.Store.ListPushSubscriptions(ctx, u.ID)
	if err != nil {
		return nil, fmt.Errorf("save push subscription: %w", err)
	}
	now := s.timestamp()
	created := now
	if i := slices.IndexFunc(existing, func(p PushSubscription) bool { return p.SubscriptionID == id }); i >= 0 {
		created = existing[i].CreatedAt
	} else if len(existing) >= MaxPushDevices {
		return nil, Conflictf("this account already has %d devices with notifications; turn one off first", MaxPushDevices)
	}
	sub := PushSubscription{
		UserID: u.ID, SubscriptionID: id, Endpoint: in.Endpoint, P256dh: in.Keys.P256dh, Auth: in.Keys.Auth,
		Kinds: kinds, Language: string(in.Language), CreatedAt: created, UpdatedAt: now,
	}
	if u.NGO {
		sub.NGOID = u.NGOID
	}
	if err := s.push.Store.PutPushSubscription(ctx, sub); err != nil {
		return nil, fmt.Errorf("save push subscription: %w", err)
	}
	return &sub, nil
}

// DeletePushSubscription removes one of the caller's subscriptions. A missing one is fine.
func (s *Service) DeletePushSubscription(ctx context.Context, userID, subscriptionID string) error {
	if s.push.Store == nil {
		return nil // push never ran here, so there is nothing to delete
	}
	if err := s.push.Store.DeletePushSubscription(ctx, userID, subscriptionID); err != nil {
		return fmt.Errorf("delete push subscription: %w", err)
	}
	return nil
}

// SendTestPush queues a test notification to every device of the caller.
func (s *Service) SendTestPush(ctx context.Context, userID string) error {
	if !s.pushEnabled() || s.push.Queue == nil {
		return errPushOff
	}
	if err := s.push.Queue.Enqueue(ctx, PushEvent{Kind: PushKindTest, UserID: userID}); err != nil {
		return fmt.Errorf("queue test push: %w", err)
	}
	return nil
}

// notifyPush queues a push event. Push is best effort: a failure is logged and never fails
// the action that triggered it.
func (s *Service) notifyPush(ctx context.Context, ev PushEvent) {
	if !s.pushEnabled() || s.push.Queue == nil {
		return
	}
	if err := s.push.Queue.Enqueue(ctx, ev); err != nil {
		s.log.ErrorContext(ctx, "queue push notification", "kind", string(ev.Kind), "wishId", ev.WishID, "err", err)
	}
}

// pushText is the notification text per kind and language. Keep it generic (see above).
var pushText = map[api.PushKind]map[string][2]string{
	api.PushKindLetterReady: {
		"en": {"A letter is ready to check", "Open Wish Tree to review it."},
		"hi": {"एक चिट्ठी जाँच के लिए तैयार है", "देखने के लिए विश ट्री खोलें।"},
	},
	api.PushKindWishClaimed: {
		"en": {"A donor claimed a wish", "Open Wish Tree to see which one."},
		"hi": {"एक दानदाता ने एक इच्छा चुनी", "कौन-सी, यह देखने के लिए विश ट्री खोलें।"},
	},
	api.PushKindGiftReceived: {
		"en": {"The NGO has your gift", "Thank you! We'll tell you when it reaches the child."},
		"hi": {"संस्था को आपका तोहफ़ा मिल गया", "धन्यवाद! बच्चे तक पहुँचने पर हम बताएँगे।"},
	},
	api.PushKindDelivered: {
		"en": {"Your gift reached the child", "Open Wish Tree to see the thank-you note."},
		"hi": {"आपका तोहफ़ा बच्चे तक पहुँच गया", "धन्यवाद-पत्र देखने के लिए विश ट्री खोलें।"},
	},
	PushKindTest: {
		"en": {"Notifications are on", "This is a test from Wish Tree."},
		"hi": {"सूचनाएँ चालू हैं", "यह विश ट्री की ओर से एक जाँच है।"},
	},
}

// pushPayload is what the service worker receives.
type pushPayload struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	URL   string `json:"url"`
	Tag   string `json:"tag"`
}

func pushURL(ev PushEvent) string {
	id := url.PathEscape(ev.WishID)
	switch ev.Kind {
	case api.PushKindLetterReady:
		return "/ngo/wishes/" + id + "/review"
	case api.PushKindWishClaimed:
		return "/ngo/wishes/" + id
	case api.PushKindGiftReceived, api.PushKindDelivered:
		return "/wishes/" + id + "/status"
	default:
		return "/"
	}
}

// DeliverPush is the queue worker's job: send one event to every matching device. A device
// that is gone is deleted; other send failures are logged and not retried, because push is
// best effort and a retry would notify the other devices twice. Only lookup errors are
// returned, so the queue retries the event.
func (s *Service) DeliverPush(ctx context.Context, ev PushEvent) error {
	text, ok := pushText[ev.Kind]
	if !ok {
		return fmt.Errorf("deliver push: unknown kind %q", ev.Kind)
	}
	if s.push.Store == nil || s.push.Sender == nil {
		return errors.New("deliver push: push is not wired")
	}
	var subs []PushSubscription
	var err error
	switch ev.Kind {
	case api.PushKindLetterReady, api.PushKindWishClaimed:
		subs, err = s.push.Store.ListNGOPushSubscriptions(ctx, ev.NGOID)
		if err == nil {
			subs, err = s.currentNGOStaff(ctx, ev.NGOID, subs)
		}
	default:
		subs, err = s.push.Store.ListPushSubscriptions(ctx, ev.UserID)
	}
	if err != nil {
		return fmt.Errorf("deliver push %s: %w", ev.Kind, err)
	}
	for _, sub := range subs {
		if ev.Kind != PushKindTest && !slices.Contains(sub.Kinds, ev.Kind) {
			continue
		}
		t, ok := text[sub.Language]
		if !ok {
			t = text["en"]
		}
		payload, _ := json.Marshal(pushPayload{Title: t[0], Body: t[1], URL: pushURL(ev), Tag: string(ev.Kind) + ":" + ev.WishID}) // strings always marshal
		gone, err := s.push.Sender.Send(ctx, sub, payload)
		switch {
		case gone:
			if err := s.push.Store.DeletePushSubscription(ctx, sub.UserID, sub.SubscriptionID); err != nil {
				s.log.ErrorContext(ctx, "delete expired push subscription", "subscriptionId", sub.SubscriptionID, "err", err)
			}
		case err != nil:
			s.log.ErrorContext(ctx, "send push notification", "kind", string(ev.Kind), "subscriptionId", sub.SubscriptionID, "err", err)
		}
	}
	return nil
}

// currentNGOStaff keeps the subscriptions of users who are still staff of ngoID and deletes
// the rest. It runs before any send, so an error retries the event without double sends.
func (s *Service) currentNGOStaff(ctx context.Context, ngoID string, subs []PushSubscription) ([]PushSubscription, error) {
	if s.push.Members == nil {
		return nil, errors.New("NGO membership check is not wired")
	}
	staff := map[string]bool{}
	kept := subs[:0:0]
	for _, sub := range subs {
		ok, seen := staff[sub.UserID]
		if !seen {
			var err error
			if ok, err = s.push.Members.IsNGOStaff(ctx, sub.UserID, ngoID); err != nil {
				return nil, fmt.Errorf("check NGO staff: %w", err)
			}
			staff[sub.UserID] = ok
		}
		if ok {
			kept = append(kept, sub)
			continue
		}
		if err := s.push.Store.DeletePushSubscription(ctx, sub.UserID, sub.SubscriptionID); err != nil {
			s.log.ErrorContext(ctx, "delete push subscription of former NGO staff", "subscriptionId", sub.SubscriptionID, "err", err)
		}
	}
	return kept, nil
}

func checkPushEndpoint(endpoint string) error {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Port() != "" {
		return Invalid("endpoint", "must be an https URL of a browser push service")
	}
	host := strings.ToLower(u.Hostname())
	for _, h := range pushServiceHosts {
		if host == h || strings.HasSuffix(host, "."+h) {
			return nil
		}
	}
	return Invalid("endpoint", "must be an https URL of a browser push service")
}

// checkPushKey checks a base64url browser key decodes to the expected length.
func checkPushKey(field, v string, size int) error {
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(v, "="))
	if err != nil || len(b) != size {
		return Invalid(field, fmt.Sprintf("must be a base64url key of %d bytes", size))
	}
	return nil
}
