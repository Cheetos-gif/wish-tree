#!/usr/bin/env bash
# Formatting, vet, lint and race-enabled tests for the Go backend.
set -euo pipefail
cd "$(dirname "$0")/../backend"

unformatted="$(gofmt -l .)"
if [ -n "$unformatted" ]; then
  echo "gofmt needed on:" >&2
  echo "$unformatted" >&2
  exit 1
fi
go vet ./...
if command -v golangci-lint >/dev/null; then
  golangci-lint run ./...
else
  echo "golangci-lint not installed, skipping (see README)." >&2
fi
go test -race ./...
