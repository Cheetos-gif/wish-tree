// Command sendDropOffEmails is the drop-off queue worker: it emails donors of Claimed
// wishes the NGO's new drop-off address. It is fed by SQS, not by API Gateway.
package main

import (
	"context"
	"os"

	"github.com/aws/aws-lambda-go/lambda"

	"github.com/Cheetos-gif/wish-tree/backend/internal/app"
)

func main() {
	log := app.Logger()
	api, err := app.New(context.Background(), log)
	if err != nil {
		log.Error("start sendDropOffEmails", "err", err)
		os.Exit(1)
	}
	lambda.Start(api.SendDropOffEmails)
}
