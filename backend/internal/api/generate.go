// Package api holds the request and response types generated from openapi/openapi.yaml.
// Regenerate with `go generate ./...` (or `pnpm gen:api` from the repo root).
package api

//go:generate go tool oapi-codegen -config oapi-codegen.yaml -o api.gen.go ../../../openapi/openapi.yaml
