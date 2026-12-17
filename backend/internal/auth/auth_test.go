package auth

import (
	"errors"
	"reflect"
	"testing"

	"github.com/aws/aws-lambda-go/events"
)

func TestParseGroups(t *testing.T) {
	tests := []struct {
		name string
		raw  any
		want []string
	}{
		{"single", "ngo", []string{"ngo"}},
		{"comma", "ngo,donor", []string{"ngo", "donor"}},
		{"bracketed", "[ngo donor]", []string{"ngo", "donor"}},
		{"json array", []any{"donor"}, []string{"donor"}},
		{"empty", "", []string{}},
		{"missing", nil, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := ParseGroups(tt.raw)
			if len(got) == 0 && len(tt.want) == 0 {
				return
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("ParseGroups(%v) = %v, want %v", tt.raw, got, tt.want)
			}
		})
	}
}

func TestRequire(t *testing.T) {
	req := func(claims map[string]any) events.APIGatewayProxyRequest {
		return events.APIGatewayProxyRequest{RequestContext: events.APIGatewayProxyRequestContext{
			Authorizer: map[string]any{"claims": claims},
		}}
	}
	tests := []struct {
		name    string
		req     events.APIGatewayProxyRequest
		group   Group
		wantErr error
		wantNGO string
	}{
		{"ngo without custom:ngoId", req(map[string]any{"sub": "s1", "cognito:groups": "ngo"}), NGO, ErrNoNGO, ""},
		{"ngo id from custom claim", req(map[string]any{"sub": "s1", "cognito:groups": "ngo", "custom:ngoId": "hope"}), NGO, nil, "hope"},
		{"donor calling ngo route", req(map[string]any{"sub": "s1", "cognito:groups": "donor"}), NGO, ErrWrongGroup, ""},
		{"ngo calling donor route", req(map[string]any{"sub": "s1", "cognito:groups": "ngo"}), Donor, ErrWrongGroup, ""},
		{"unsafe ngo id", req(map[string]any{"sub": "s1", "cognito:groups": "ngo", "custom:ngoId": "../x"}), NGO, ErrWrongGroup, ""},
		{"no claims", events.APIGatewayProxyRequest{}, Donor, ErrUnauthenticated, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, err := Require(tt.req, tt.group)
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if err == nil && c.NGOID != tt.wantNGO && tt.group == NGO {
				t.Errorf("NGOID = %s, want %s", c.NGOID, tt.wantNGO)
			}
		})
	}
}
