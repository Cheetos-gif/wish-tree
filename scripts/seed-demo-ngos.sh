#!/usr/bin/env bash
# Demo data for the NGOs table. Sample data only: no real NGOs, people or addresses.
# demo-ngo-3 has no drop-off address, so you can demo the "no address yet" claim notice.
#
#   ./scripts/seed-demo-ngos.sh seed
#       Writes scripts/demo-ngos.json to the NGOs table (overwrites the demo-ngo-* items).
#
#   USER_POOL_ID=ap-south-1_xxxx ./scripts/seed-demo-ngos.sh link <email> <ngoId>
#       Makes a signed-up user NGO staff: sets custom:ngoId, adds them to the ngo group and
#       removes them from donor. They must sign out and in again for a new ID token.
#
# Uses your AWS CLI profile (AWS_PROFILE / AWS_REGION). Nothing here runs in CI.
set -euo pipefail
cd "$(dirname "$0")/.."

region="${AWS_REGION:-ap-south-1}"

case "${1:-}" in
  seed)
    aws dynamodb batch-write-item --region "$region" \
      --request-items file://scripts/demo-ngos.json
    echo "Seeded demo-ngo-1, demo-ngo-2, demo-ngo-3 into NGOs."
    ;;
  link)
    email="${2:?usage: link <email> <ngoId>}"
    ngo_id="${3:?usage: link <email> <ngoId>}"
    pool="${USER_POOL_ID:?set USER_POOL_ID (stack output UserPoolId)}"
    aws cognito-idp admin-update-user-attributes --region "$region" \
      --user-pool-id "$pool" --username "$email" \
      --user-attributes Name=custom:ngoId,Value="$ngo_id"
    aws cognito-idp admin-add-user-to-group --region "$region" \
      --user-pool-id "$pool" --username "$email" --group-name ngo
    aws cognito-idp admin-remove-user-from-group --region "$region" \
      --user-pool-id "$pool" --username "$email" --group-name donor || true
    echo "Linked the user to $ngo_id. They need to sign in again."
    ;;
  *)
    sed -n '2,11p' "$0"
    exit 1
    ;;
esac
