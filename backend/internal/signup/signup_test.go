package signup

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"reflect"
	"testing"

	"github.com/aws/aws-lambda-go/events"
	cip "github.com/aws/aws-sdk-go-v2/service/cognitoidentityprovider"
)

type fakeCognito struct {
	calls []*cip.AdminAddUserToGroupInput
	err   error
}

func (f *fakeCognito) AdminAddUserToGroup(_ context.Context, in *cip.AdminAddUserToGroupInput, _ ...func(*cip.Options)) (*cip.AdminAddUserToGroupOutput, error) {
	f.calls = append(f.calls, in)
	return &cip.AdminAddUserToGroupOutput{}, f.err
}

func event(source string) Event {
	return Event{
		CognitoEventUserPoolsHeader: events.CognitoEventUserPoolsHeader{
			TriggerSource: source,
			UserPoolID:    "ap-south-1_example",
			UserName:      "0b6c1f2e-sub",
		},
		Request: events.CognitoEventUserPoolsPostConfirmationRequest{
			UserAttributes: map[string]string{"email": "new.donor@example.com"},
		},
	}
}

func TestHandle(t *testing.T) {
	tests := []struct {
		name      string
		ev        Event
		cognitErr error
		wantCalls int
		wantErr   bool
	}{
		{"confirmed sign-up joins donor", event("PostConfirmation_ConfirmSignUp"), nil, 1, false},
		{"password reset is ignored", event("PostConfirmation_ConfirmForgotPassword"), nil, 0, false},
		{"cognito error is returned", event("PostConfirmation_ConfirmSignUp"), errors.New("throttled"), 1, true},
		{"missing user", func() Event { e := event("PostConfirmation_ConfirmSignUp"); e.UserName = ""; return e }(), nil, 0, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fc := &fakeCognito{err: tt.cognitErr}
			var logs bytes.Buffer
			out, err := New(fc, slog.New(slog.NewJSONHandler(&logs, nil))).Handle(context.Background(), tt.ev)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if !reflect.DeepEqual(out, tt.ev) {
				t.Error("event was changed")
			}
			if len(fc.calls) != tt.wantCalls {
				t.Fatalf("calls = %d, want %d", len(fc.calls), tt.wantCalls)
			}
			if tt.wantCalls == 1 {
				c := fc.calls[0]
				if *c.GroupName != "donor" || *c.UserPoolId != "ap-south-1_example" || *c.Username != "0b6c1f2e-sub" {
					t.Errorf("call = %+v", c)
				}
			}
			if bytes.Contains(logs.Bytes(), []byte("new.donor@example.com")) {
				t.Errorf("email logged: %s", logs.String())
			}
		})
	}
}
