// Package push sends Web Push notifications to browsers, signed with the server's VAPID key
// pair. The payload is encrypted for the browser by webpush-go (RFC 8291).
package push

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"sync"

	"github.com/SherClockHolmes/webpush-go"
	"github.com/aws/aws-sdk-go-v2/aws"
	cip "github.com/aws/aws-sdk-go-v2/service/cognitoidentityprovider"
	ciptypes "github.com/aws/aws-sdk-go-v2/service/cognitoidentityprovider/types"

	"github.com/Cheetos-gif/wish-tree/backend/internal/auth"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// TTL is how long a push service keeps a message for a device that is offline.
const TTL = 24 * 60 * 60

// KeyLoader returns the VAPID private key (base64url). It is called on the first send only.
type KeyLoader func(ctx context.Context) (string, error)

// Sender implements wish.PushSender.
type Sender struct {
	publicKey  string
	subscriber string // contact address the push services see in the VAPID token
	loadKey    KeyLoader
	client     webpush.HTTPClient

	mu         sync.Mutex
	privateKey string
}

// NewSender returns a Sender. subscriber is an email address or an https URL.
func NewSender(publicKey, subscriber string, loadKey KeyLoader, client webpush.HTTPClient) *Sender {
	return &Sender{publicKey: publicKey, subscriber: subscriber, loadKey: loadKey, client: client}
}

func (s *Sender) key(ctx context.Context) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.privateKey == "" {
		k, err := s.loadKey(ctx)
		if err != nil {
			return "", fmt.Errorf("load VAPID private key: %w", err)
		}
		s.privateKey = k
	}
	return s.privateKey, nil
}

// Send delivers payload to one browser. It reports gone for 404 and 410, which mean the
// subscription expired or the user revoked it.
func (s *Sender) Send(ctx context.Context, sub wish.PushSubscription, payload []byte) (bool, error) {
	key, err := s.key(ctx)
	if err != nil {
		return false, err
	}
	res, err := webpush.SendNotificationWithContext(ctx, payload,
		&webpush.Subscription{Endpoint: sub.Endpoint, Keys: webpush.Keys{Auth: sub.Auth, P256dh: sub.P256dh}},
		&webpush.Options{
			HTTPClient:      s.client,
			Subscriber:      s.subscriber,
			TTL:             TTL,
			Urgency:         webpush.UrgencyNormal,
			VAPIDPublicKey:  s.publicKey,
			VAPIDPrivateKey: key,
		})
	if err != nil {
		return false, fmt.Errorf("send push: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096)) // let the connection be reused
	switch {
	case res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone:
		return true, nil
	case res.StatusCode >= 300:
		return false, fmt.Errorf("push service answered %d", res.StatusCode)
	}
	return false, nil
}

// Cognito is the part of *cognitoidentityprovider.Client the membership check uses.
type Cognito interface {
	AdminGetUser(ctx context.Context, in *cip.AdminGetUserInput, optFns ...func(*cip.Options)) (*cip.AdminGetUserOutput, error)
	AdminListGroupsForUser(ctx context.Context, in *cip.AdminListGroupsForUserInput, optFns ...func(*cip.Options)) (*cip.AdminListGroupsForUserOutput, error)
}

// Members implements wish.NGOMembers from the user pool. The user name is the Cognito sub
// (sign-in is by email alias), which is the user id a subscription holds.
type Members struct {
	cognito Cognito
	poolID  string
}

// NewMembers returns Members for one user pool.
func NewMembers(c Cognito, poolID string) *Members { return &Members{cognito: c, poolID: poolID} }

// IsNGOStaff is true when the user exists, is enabled, has custom:ngoId = ngoID and is in
// the ngo group.
func (m *Members) IsNGOStaff(ctx context.Context, userID, ngoID string) (bool, error) {
	u, err := m.cognito.AdminGetUser(ctx, &cip.AdminGetUserInput{UserPoolId: &m.poolID, Username: &userID})
	var gone *ciptypes.UserNotFoundException
	switch {
	case errors.As(err, &gone):
		return false, nil
	case err != nil:
		return false, fmt.Errorf("get user: %w", err)
	}
	if !u.Enabled || !slices.ContainsFunc(u.UserAttributes, func(a ciptypes.AttributeType) bool {
		return aws.ToString(a.Name) == "custom:ngoId" && aws.ToString(a.Value) == ngoID
	}) {
		return false, nil
	}
	g, err := m.cognito.AdminListGroupsForUser(ctx, &cip.AdminListGroupsForUserInput{UserPoolId: &m.poolID, Username: &userID})
	if err != nil {
		return false, fmt.Errorf("list user groups: %w", err)
	}
	// shortcut: reads the first page only (60 groups); the pool has two.
	return slices.ContainsFunc(g.Groups, func(t ciptypes.GroupType) bool {
		return aws.ToString(t.GroupName) == string(auth.NGO)
	}), nil
}
