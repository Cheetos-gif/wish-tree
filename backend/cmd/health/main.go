// Command health is the /health Lambda. It needs no AWS clients.
package main

import (
	"os"

	"github.com/aws/aws-lambda-go/lambda"

	"github.com/Cheetos-gif/wish-tree/backend/internal/app"
	"github.com/Cheetos-gif/wish-tree/backend/internal/handler"
	"github.com/Cheetos-gif/wish-tree/backend/internal/web"
)

func main() {
	api := handler.New(handler.Deps{
		Web: web.Responder{AllowOrigin: os.Getenv("FRONTEND_ORIGIN"), Log: app.Logger()},
	})
	lambda.Start(api.Health)
}
