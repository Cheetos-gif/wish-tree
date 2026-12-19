// Command devserver runs the Wish Tree API on local emulators for development. It refuses to
// start unless APP_ENV=local, and it only talks to loopback or Compose-internal endpoints.
//
//	devserver serve [--listen=127.0.0.1:8080] [--spec=PATH]
//	devserver init --fixtures=DIR --images=DIR
//	devserver seed --fixtures=DIR --images=DIR
//	devserver healthcheck [--url=http://127.0.0.1:8080/health]
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Cheetos-gif/wish-tree/backend/internal/app"
	"github.com/Cheetos-gif/wish-tree/backend/internal/localdev"
)

const usage = `usage: devserver <command> [flags]

commands:
  serve        run the local API and the drop-off queue worker
  init         wait for the emulators, create missing resources and insert missing fixtures
  seed         same as init; never overwrites existing data
  healthcheck  exit 0 when the local API answers /health

All commands need APP_ENV=local.
`

func main() {
	os.Exit(run(os.Args[1:], os.Stderr))
}

func run(args []string, stderr io.Writer) int {
	if len(args) == 0 {
		_, _ = fmt.Fprint(stderr, usage)
		return 2
	}
	if os.Getenv("APP_ENV") != "local" {
		_, _ = fmt.Fprintln(stderr, localdev.ErrNotLocal)
		return 2
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	var err error
	switch cmd, rest := args[0], args[1:]; cmd {
	case "serve":
		err = serve(ctx, rest, stderr)
	case "init", "seed":
		err = bootstrap(ctx, cmd, rest, stderr)
	case "healthcheck":
		err = healthcheck(ctx, rest, stderr)
	default:
		_, _ = fmt.Fprintf(stderr, "unknown command %q\n\n%s", cmd, usage)
		return 2
	}
	var usageErr usageError
	switch {
	case err == nil:
		return 0
	case errors.As(err, &usageErr):
		return 2
	default:
		_, _ = fmt.Fprintln(stderr, err)
		return 1
	}
}

// usageError marks a flag error that flag.FlagSet has already printed.
type usageError struct{ error }

func parse(fs *flag.FlagSet, args []string) error {
	if err := fs.Parse(args); err != nil {
		return usageError{err}
	}
	if fs.NArg() > 0 {
		_, _ = fmt.Fprintf(fs.Output(), "unexpected argument %q\n", fs.Arg(0))
		return usageError{errors.New("unexpected argument")}
	}
	return nil
}

func serve(ctx context.Context, args []string, stderr io.Writer) error {
	cfg, err := localdev.LoadConfig()
	if err != nil {
		return err
	}
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.StringVar(&cfg.Listen, "listen", cfg.Listen, "address to listen on")
	fs.StringVar(&cfg.SpecPath, "spec", cfg.SpecPath, "path to openapi/openapi.yaml")
	if err := parse(fs, args); err != nil {
		return err
	}
	log := app.Logger()
	srv, err := localdev.NewServer(ctx, cfg, log)
	if err != nil {
		return fmt.Errorf("start local API: %w", err)
	}
	return srv.Run(ctx)
}

func bootstrap(ctx context.Context, cmd string, args []string, stderr io.Writer) error {
	cfg, err := localdev.LoadConfig()
	if err != nil {
		return err
	}
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(stderr)
	fixtures := fs.String("fixtures", "", "folder with ngos.json, wishes.json and uploads.tsv")
	images := fs.String("images", "", "folder with the fixture pictures")
	if err := parse(fs, args); err != nil {
		return err
	}
	if *fixtures == "" || *images == "" {
		_, _ = fmt.Fprintln(stderr, "--fixtures and --images are required")
		return usageError{errors.New("missing flags")}
	}
	app.Logger()
	return localdev.Bootstrap(ctx, cfg, *fixtures, *images)
}

func healthcheck(ctx context.Context, args []string, stderr io.Writer) error {
	fs := flag.NewFlagSet("healthcheck", flag.ContinueOnError)
	fs.SetOutput(stderr)
	url := fs.String("url", "http://127.0.0.1:8080/health", "health URL of the local API")
	if err := parse(fs, args); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, *url, nil)
	if err != nil {
		return fmt.Errorf("health check: %w", err)
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("health check: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4<<10))
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("health check: status %d", res.StatusCode)
	}
	return nil
}
