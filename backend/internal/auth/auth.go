// Package auth reads the caller from the Cognito authorizer claims and enforces the
// `ngo` / `donor` group (cognito:groups claim). API Gateway only checks the token.
package auth

import (
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/aws/aws-lambda-go/events"
)

// Group is a Cognito user pool group.
type Group string

const (
	NGO   Group = "ngo"
	Donor Group = "donor"
)

var (
	// ErrUnauthenticated means no verified claims reached the Lambda (HTTP 401).
	ErrUnauthenticated = errors.New("unauthenticated")
	// ErrWrongGroup means the caller is not in the group the route needs (HTTP 403).
	ErrWrongGroup = errors.New("wrong group")
	// ErrNoNGO means an ngo user has no valid custom:ngoId (HTTP 403). It wraps ErrWrongGroup.
	ErrNoNGO = fmt.Errorf("no NGO linked to this account: %w", ErrWrongGroup)
)

// Caller is the signed-in user.
type Caller struct {
	Sub    string
	Email  string
	Name   string
	Groups []string
	// NGOID is the custom:ngoId claim. Only an admin can set it (the app client can't write
	// it), so several staff can share one NGO. Required for ngo routes.
	NGOID string
}

// In reports whether the caller is in g.
func (c Caller) In(g Group) bool {
	for _, x := range c.Groups {
		if x == string(g) {
			return true
		}
	}
	return false
}

// ParseGroups reads cognito:groups. REST API authorizers pass it as a string such as
// "ngo", "ngo,donor" or "[ngo donor]"; a JSON array is accepted too.
func ParseGroups(raw any) []string {
	switch v := raw.(type) {
	case []any:
		out := make([]string, 0, len(v))
		for _, g := range v {
			if s, ok := g.(string); ok && s != "" {
				out = append(out, s)
			}
		}
		return out
	case []string:
		return v
	case string:
		s := strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(v), "["), "]")
		return strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ' ' })
	default:
		return nil
	}
}

func claimString(claims map[string]any, key string) string {
	s, _ := claims[key].(string)
	return s
}

// FromRequest returns the caller, or ErrUnauthenticated if there are no claims.
func FromRequest(req events.APIGatewayProxyRequest) (Caller, error) {
	claims, _ := req.RequestContext.Authorizer["claims"].(map[string]any)
	sub := claimString(claims, "sub")
	if sub == "" {
		return Caller{}, ErrUnauthenticated
	}
	c := Caller{
		Sub:    sub,
		Email:  claimString(claims, "email"),
		Name:   claimString(claims, "name"),
		Groups: ParseGroups(claims["cognito:groups"]),
		NGOID:  claimString(claims, "custom:ngoId"),
	}
	return c, nil
}

// safeID keeps ids usable in S3 keys and DynamoDB keys.
var safeID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Require returns the caller if they are in g: ErrUnauthenticated or ErrWrongGroup otherwise.
func Require(req events.APIGatewayProxyRequest, g Group) (Caller, error) {
	c, err := FromRequest(req)
	if err != nil {
		return Caller{}, err
	}
	if !c.In(g) {
		return Caller{}, fmt.Errorf("need group %s: %w", g, ErrWrongGroup)
	}
	if g == NGO && !safeID.MatchString(c.NGOID) {
		return Caller{}, ErrNoNGO
	}
	return c, nil
}
