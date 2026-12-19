# Deploy

> **In short:** a merge to `main` deploys the changed parts of the dev stage by itself, after their checks pass again. Nobody deploys by hand for a normal change. The steps below are for setting up a new stack or account.
>
> **Next:** [AWS account limits](aws-account.md) · [the live dev stage](live-dev-stage.md) · [security review](security.md)

[Back to the docs index](../README.md)

## Automatic deploys

Every push to `main` (a merged pull request) starts `.github/workflows/deploy.yml`. Each part deploys only when its own files changed:

| Part                                                       | Deploys when these change                                                                           | Checks it runs again first |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------- |
| The stack (API, Lambdas, tables, buckets, queues, Cognito) | `infra/`, `backend/`, `openapi/`, `amplify.yml`, the root package and workspace files, `deploy.yml` | `ci-backend`, `ci-infra`   |
| The web app (Amplify)                                      | `frontend/`, `shared/`, `infra/`, `openapi/`, the root package files, `deploy.yml`                  | `ci-frontend`              |

The pull request already ran the full checks. The deploy runs the fast checks again on the merge commit to catch a bad merge. The stack deploys with `cdk deploy`, then the web app deploys on Amplify. A docs-only change deploys nothing.

GitHub signs in to AWS with OIDC roles (`wish-tree-github-infra-deploy`, `wish-tree-github-deploy`), limited to the `main` branch, so no AWS keys are stored in GitHub. The deploy settings (emails, region, Bedrock model) are in the SSM parameter `/wish-tree/dev/config`, not in the repo.

To redeploy everything, for example after a failed deploy, start the workflow by hand from the GitHub Actions tab (`workflow_dispatch`). An automatic run looks only at the files of the last push.

To make `main` safe, a repo admin should require a pull request and these checks in the branch protection rules: `lint`, `workflow lint`, `frontend`, `backend`, `infra`, `tooling` and `local stack`. [Testing and CI](../development/testing-and-ci.md#ci-workflows) explains each one.

## Who may run AWS commands

The rules for AI coding agents are golden rule 3 in [`AGENTS.md`](../../AGENTS.md). In short: run `cdk diff` and `synth:check` before every deploy, a dev deploy needs no extra approval, and a `prod` deploy, a delete or a spend change needs an explicit yes from the owner.

## The first deploy of a stack

One person deploys the shared dev stack by hand the first time; everyone else points their `.env` at it.

1. Configure credentials: `aws configure sso` (or `aws configure`), set `AWS_PROFILE` in `.env`.
2. Fill the infra values in `.env` (all listed in `.env.example`):
   - `STAGE` (default `dev`): names the stack `WishTree-<stage>` and every fixed resource name, so stages can share an account.
   - `WISH_TREE_REGION` (default `ap-south-1`; `.env.example` sets `ap-southeast-2`). The stack ignores `AWS_REGION`, so a CLI profile can't move it by accident. A project from "Sign up for AWS (new)" is locked to one region (Sydney for India), so use that region there.
   - `SES_SENDER_EMAIL`, `BUDGET_ALERT_EMAIL`, and in the SES sandbox `SES_SANDBOX_RECIPIENTS`.
   - `BEDROCK_MODEL_ID` and `BEDROCK_REGION` (default: the stack region). The model must accept images: the pipeline has Bedrock read the handwriting, because Textract is not available on the AWS Free plan. `.env.example` uses `amazon.nova-pro-v1:0` (in-region in Sydney). An id that starts with `in.`, `apac.`, `us.`, `eu.` or `global.` is a cross-region inference profile; the stack then allows the profile and its model in any region of that geography. Read [AWS account limits](aws-account.md) first: on an account from the new AWS experience, use a plain model id.
   - `FRONTEND_ORIGIN`: exactly one origin (no list, no `*`). It is the only origin API CORS and the letters bucket CORS allow, so local dev and the Amplify site can't both work against one deploy.
   - `AMPLIFY_BRANCH` (default `main`).
3. Once per account and region: `pnpm --filter @wish-tree/infra bootstrap`.
4. `pnpm run deploy`. Approve the IAM changes.
5. Confirm the emails AWS sends: the SES sender verification, the Budgets subscription, and the "AWS Notification - Subscription Confirmation" for the pipeline alert topic (sent to `BUDGET_ALERT_EMAIL`). Until that confirmation link is clicked, no pipeline alert is sent.
6. Email (SES). New accounts are in the SES sandbox: mail only goes to verified addresses. Either verify each demo donor address (SES console → Identities → Create identity → Email address, then click the link) and list them in `SES_SANDBOX_RECIPIENTS` so the Lambdas may send to them, or request production access (SES console → Account dashboard → Request production access). Lambdas may send only from `SES_SENDER_EMAIL`.
   - **Done on the live dev stage:** both options. Three demo addresses are verified and listed in `SES_SANDBOX_RECIPIENTS` (in the SSM parameter `/wish-tree/dev/config`). Production access was requested on 20 Dec 2026, and the request is pending. When AWS approves it, `aws sesv2 get-account` shows `ProductionAccessEnabled: true`, and `SES_SANDBOX_RECIPIENTS` can be emptied.
7. Bedrock: in the Bedrock console (region `BEDROCK_REGION`) → Model access, enable the model behind `BEDROCK_MODEL_ID`.
8. Copy the stack outputs into `.env` for local dev (`ApiUrl` → `VITE_API_URL`, `UserPoolId` → `VITE_COGNITO_USER_POOL_ID`, `UserPoolClientId` → `VITE_COGNITO_CLIENT_ID`, `CdnUrl` → `VITE_CDN_URL`).
9. Frontend hosting: the stack creates the Amplify app with the `VITE_*` variables, the security headers and the build spec (`amplify.yml` at the repo root, which installs from the root and builds `shared` and `frontend`). Connect the GitHub repo in the Amplify console, then set `FRONTEND_ORIGIN` to the Amplify URL and deploy again so CORS allows it.
10. Demo data and NGO staff: `STAGE=dev ./scripts/seed-demo.sh seed` writes three sample NGOs and twelve sample wishes in every status (two waiting for review, two in Hindi), with drawn sample pictures (no real children or letters). An NGO staff member signs up in the app, then `STAGE=dev ./scripts/seed-demo.sh link <their email> demo-ngo-1` sets `custom:ngoId`, adds them to `ngo` and removes them from `donor`. They sign in again to get the new token, and can set the NGO's name, city and address on the profile page.
11. Smoke test: `curl <ApiUrl>health`.

## Turn on push notifications

Push notifications are off until the stack has a VAPID key pair. The public key goes in the config; the private key stays in SSM Parameter Store and only the push worker can read it.

1. Make a key pair (any Web Push tool works): `npx web-push generate-vapid-keys`.
2. Store the private key as a SecureString, under the AWS managed key:

   ```bash
   aws ssm put-parameter --region ap-southeast-2 --type SecureString \
     --name /wish-tree/dev/vapid-private-key --value '<private key>'
   ```

3. Set `VAPID_PUBLIC_KEY=<public key>` in `.env` and in the deploy config `/wish-tree/dev/config` ([live dev stage](live-dev-stage.md)), then deploy.
4. Check: `curl <ApiUrl>push/config` answers `"enabled":true`.

Keep the pair: a new key pair makes every saved subscription stop working, and users must turn notifications on again.

## Check the IAM policies

Run IAM Access Analyzer on the deployed stack after any IAM change and before a `prod` deploy. It only reads, but it needs AWS credentials, so CI can't run it. It checks every inline role policy of the stack and prints only `ERROR` and `SECURITY_WARNING` findings, so no output means no findings.

```bash
stack=WishTree-dev region=ap-southeast-2
for role in $(aws cloudformation list-stack-resources --region "$region" --stack-name "$stack" \
    --query "StackResourceSummaries[?ResourceType=='AWS::IAM::Role'].PhysicalResourceId" --output text); do
  for policy in $(aws iam list-role-policies --role-name "$role" --query PolicyNames --output text); do
    aws iam get-role-policy --role-name "$role" --policy-name "$policy" --query PolicyDocument >policy.json
    aws accessanalyzer validate-policy --region "$region" --policy-type IDENTITY_POLICY \
      --policy-document file://policy.json \
      --query "findings[?findingType=='ERROR' || findingType=='SECURITY_WARNING'].[findingType,issueCode]" \
      --output text | sed "s|^|$role/$policy: |"
  done
done
rm -f policy.json
```

## Notes

- The letters bucket and its S3 access-log bucket are `RETAIN` (children's data and its audit trail); other resources are `DESTROY` so `cdk destroy` cleans up. All four tables have point-in-time recovery.
- Lambda concurrency: the API Lambdas are bounded by the API throttling ([the API](../architecture/api.md#how-the-api-behaves)). `PIPELINE_RESERVED_CONCURRENCY` caps the pipeline, but AWS keeps at least 100 unreserved, so new accounts with a total limit of 10 can't reserve any. Leave it empty there.

**Next:** [AWS account limits](aws-account.md)
