// Command getNgoProfile is the getNgoProfile Lambda (see openapi/openapi.yaml).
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
		log.Error("start getNgoProfile", "err", err)
		os.Exit(1)
	}
	lambda.Start(api.GetNGOProfile)
}
