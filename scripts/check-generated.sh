#!/usr/bin/env bash
# Fails when the generated API types are out of date with openapi/openapi.yaml.
set -euo pipefail
cd "$(dirname "$0")/.."

generated=(backend/internal/api/api.gen.go shared/src/api/openapi.gen.ts)
./scripts/gen-api.sh
if ! git diff --exit-code -- "${generated[@]}"; then
  echo "Generated API types are out of date. Run 'npm run gen:api' and commit the result." >&2
  exit 1
fi
if [ -n "$(git ls-files --others --exclude-standard -- "${generated[@]}")" ]; then
  echo "Generated API types are not committed. Run 'npm run gen:api' and commit the result." >&2
  exit 1
fi
echo "Generated API types are up to date."
