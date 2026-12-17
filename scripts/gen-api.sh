#!/usr/bin/env bash
# Regenerates Go and TypeScript types from openapi/openapi.yaml.
set -euo pipefail
cd "$(dirname "$0")/.."

(cd backend && go generate ./internal/api/...)
npx openapi-typescript openapi/openapi.yaml -o shared/src/api/openapi.gen.ts
npx prettier --write shared/src/api/openapi.gen.ts >/dev/null
