// Command postConfirmation is the Cognito post-confirmation trigger: it adds every newly
// confirmed self sign-up to the donor group.
package main

import (
	"context"
	"os"

	"github.com/aws/aws-lambda-go/lambda"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	cip "github.com/aws/aws-sdk-go-v2/service/cognitoidentityprovider"

	"github.com/Cheetos-gif/wish-tree/backend/internal/logging"
	"github.com/Cheetos-gif/wish-tree/backend/internal/signup"
)

func main() {
	log := logging.New(os.Stdout)
	cfg, err := awsconfig.LoadDefaultConfig(context.Background())
	if err != nil {
		log.Error("start postConfirmation", "err", err)
		os.Exit(1)
	}
	lambda.Start(signup.New(cip.NewFromConfig(cfg), log).Handle)
}
