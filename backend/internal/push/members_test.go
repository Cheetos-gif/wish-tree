package push_test

import (
	"context"
	"errors"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	cip "github.com/aws/aws-sdk-go-v2/service/cognitoidentityprovider"
	ciptypes "github.com/aws/aws-sdk-go-v2/service/cognitoidentityprovider/types"

	"github.com/Cheetos-gif/wish-tree/backend/internal/push"
)

type fakeCognito struct {
	user    *cip.AdminGetUserOutput
	getErr  error
	groups  []string
	listErr error
}

func (f fakeCognito) AdminGetUser(_ context.Context, in *cip.AdminGetUserInput, _ ...func(*cip.Options)) (*cip.AdminGetUserOutput, error) {
	if aws.ToString(in.UserPoolId) != "pool-1" || aws.ToString(in.Username) != "sub-1" {
		return nil, errors.New("wrong pool or user")
	}
	return f.user, f.getErr
}

func (f fakeCognito) AdminListGroupsForUser(context.Context, *cip.AdminListGroupsForUserInput, ...func(*cip.Options)) (*cip.AdminListGroupsForUserOutput, error) {
	out := &cip.AdminListGroupsForUserOutput{}
	for _, g := range f.groups {
		out.Groups = append(out.Groups, ciptypes.GroupType{GroupName: aws.String(g)})
	}
	return out, f.listErr
}

func user(enabled bool, ngoID string) *cip.AdminGetUserOutput {
	return &cip.AdminGetUserOutput{Enabled: enabled, UserAttributes: []ciptypes.AttributeType{
		{Name: aws.String("email"), Value: aws.String("staff@example.org")},
		{Name: aws.String("custom:ngoId"), Value: aws.String(ngoID)},
	}}
}

func TestIsNGOStaff(t *testing.T) {
	tests := []struct {
		name    string
		cognito fakeCognito
		want    bool
		wantErr bool
	}{
		{"staff", fakeCognito{user: user(true, "ngo-a"), groups: []string{"ngo"}}, true, false},
		{"moved to another NGO", fakeCognito{user: user(true, "ngo-b"), groups: []string{"ngo"}}, false, false},
		{"removed from the ngo group", fakeCognito{user: user(true, "ngo-a"), groups: []string{"donor"}}, false, false},
		{"disabled", fakeCognito{user: user(false, "ngo-a"), groups: []string{"ngo"}}, false, false},
		{"deleted", fakeCognito{getErr: &ciptypes.UserNotFoundException{}}, false, false},
		{"get fails", fakeCognito{getErr: errors.New("throttled")}, false, true},
		{"groups fail", fakeCognito{user: user(true, "ngo-a"), listErr: errors.New("throttled")}, false, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := push.NewMembers(tt.cognito, "pool-1").IsNGOStaff(context.Background(), "sub-1", "ngo-a")
			if got != tt.want || (err != nil) != tt.wantErr {
				t.Errorf("got %v, %v", got, err)
			}
		})
	}
}
