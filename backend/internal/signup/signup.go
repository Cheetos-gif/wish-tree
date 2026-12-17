// Package signup is the Cognito post-confirmation trigger: every user who confirms a
// self sign-up joins the donor group, so they can claim wishes. NGO staff are added to the
// ngo group by an admin; this trigger never touches that group.
package signup

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/aws"
	cip "github.com/aws/aws-sdk-go-v2/service/cognitoidentityprovider"

	"github.com/Cheetos-gif/wish-tree/backend/internal/auth"
)

// Event is the Cognito post-confirmation event.
type Event = events.CognitoEventUserPoolsPostConfirmation

// confirmSignUp is the trigger source for a confirmed self sign-up. A confirmed password
// reset (PostConfirmation_ConfirmForgotPassword) is ignored.
const confirmSignUp = "PostConfirmation_ConfirmSignUp"

// Cognito is the part of *cognitoidentityprovider.Client the trigger uses.
type Cognito interface {
	AdminAddUserToGroup(ctx context.Context, in *cip.AdminAddUserToGroupInput, optFns ...func(*cip.Options)) (*cip.AdminAddUserToGroupOutput, error)
}

// Trigger adds newly confirmed users to the donor group.
type Trigger struct {
	cognito Cognito
	log     *slog.Logger
}

// New returns the trigger.
func New(c Cognito, log *slog.Logger) *Trigger { return &Trigger{cognito: c, log: log} }

// Handle adds the user to the donor group and returns the event unchanged. The pool is
// taken from the event, so the function needs no pool ARN in its environment.
//
// A failure is returned to Cognito: the user is already confirmed, but the error shows up
// in the Lambda error metric and the sign-up screen instead of as a silent 403 on claim.
// AdminAddUserToGroup is idempotent, so an admin can safely re-run it by hand.
func (t *Trigger) Handle(ctx context.Context, ev Event) (Event, error) {
	if ev.TriggerSource != confirmSignUp {
		return ev, nil
	}
	if ev.UserPoolID == "" || ev.UserName == "" {
		return ev, fmt.Errorf("post-confirmation event without pool or user")
	}
	_, err := t.cognito.AdminAddUserToGroup(ctx, &cip.AdminAddUserToGroupInput{
		UserPoolId: aws.String(ev.UserPoolID),
		Username:   aws.String(ev.UserName),
		GroupName:  aws.String(string(auth.Donor)),
	})
	if err != nil {
		// The user name is the Cognito sub (sign-in is by email alias), not an email.
		t.log.ErrorContext(ctx, "add user to donor group", "user", ev.UserName, "err", err)
		return ev, fmt.Errorf("add user to %s group: %w", auth.Donor, err)
	}
	t.log.InfoContext(ctx, "user added to donor group", "user", ev.UserName)
	return ev, nil
}
