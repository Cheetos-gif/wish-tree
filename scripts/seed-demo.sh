#!/usr/bin/env bash
# Separate AWS CLI + Bash tool, not part of the local workflow (`make up` seeds the offline stack).
# Demo data for a deployed stack. Sample data only: no real children, letters, NGOs, people
# or addresses. demo-ngo-3 has no drop-off address, so you can demo the "no address yet" notice.
#
#   STAGE=dev ./scripts/seed-demo.sh seed
#       Writes 3 NGOs and 12 wishes in every status (2 waiting for review, 1 in Hindi on the
#       board), and uploads the sample pictures in scripts/demo-images. Overwrites demo-* items.
#
#   STAGE=dev ./scripts/seed-demo.sh link <email> <ngoId>
#       Makes a signed-up user NGO staff: sets custom:ngoId, adds them to the ngo group and
#       removes them from donor. They must sign out and in again for a new ID token.
#
# Reads table, bucket and pool names from the WishTree-$STAGE stack outputs. Uses your AWS CLI
# profile. Region: WISH_TREE_REGION (default ap-south-1). STAGE and WISH_TREE_REGION come from
# the shell, else from .env, like the CDK app. Nothing here runs in CI.
set -euo pipefail
cd "$(dirname "$0")/.."

# Last NAME=value in .env, without quotes or a CR. Read as text, never sourced.
env_file_value() {
  [ -f .env ] || return 0
  sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '\r' | sed -e 's/^["'\'']//' -e 's/["'\'']$//'
}

stage="${STAGE:-$(env_file_value STAGE)}"
stage="${stage:-dev}"
region="${WISH_TREE_REGION:-$(env_file_value WISH_TREE_REGION)}"
region="${region:-ap-south-1}"
stack="WishTree-$stage"

output() {
  aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}

case "${1:-}" in
  seed)
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    WISHES_TABLE="$(output WishesTableName)" NGOS_TABLE="$(output NgosTableName)" \
      CDN_URL="$(output CdnUrl)" node scripts/demo-wishes.mjs "$tmp"
    letters="$(output LettersBucketName)"
    redacted="$(output RedactedBucketName)"
    while IFS=$'\t' read -r kind file key; do
      bucket="$letters"
      [ "$kind" = redacted ] && bucket="$redacted"
      aws s3 cp --region "$region" --only-show-errors --content-type image/png \
        "scripts/demo-images/$file" "s3://$bucket/$key"
    done <"$tmp/uploads.tsv"
    aws dynamodb batch-write-item --region "$region" --request-items "file://$tmp/ngos.json"
    aws dynamodb batch-write-item --region "$region" --request-items "file://$tmp/wishes.json"
    echo "Seeded $stack. Link an NGO user to demo-ngo-1 to see the review queue."
    ;;
  link)
    email="${2:?usage: link <email> <ngoId>}"
    ngo_id="${3:?usage: link <email> <ngoId>}"
    pool="$(output UserPoolId)"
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
    sed -n '2,14p' "$0"
    exit 1
    ;;
esac
