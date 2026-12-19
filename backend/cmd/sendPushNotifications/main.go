// Command sendPushNotifications is the push queue worker: it sends Web Push notifications to the
// browsers that asked for them. It is fed by SQS, not by API Gateway.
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
		log.Error("start sendPushNotifications", "err", err)
		os.Exit(1)
	}
	lambda.Start(api.SendPushNotifications)
}
