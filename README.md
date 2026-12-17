# Wish Tree

Built for **Winter Hacks** (WeMakeDevs x AWS Builder Center).

NGO staff upload photos of kids' handwritten Christmas wishes. An AWS pipeline reads the handwriting (Textract), extracts the wish, age and a gift idea and hides names (Bedrock), and blurs faces (Rekognition). NGO staff review and approve each wish. Donors browse a public wish board, claim a wish and send the gift to the NGO. The NGO marks the wish delivered and uploads a thank-you note, and the donor gets an email (SES).

> Status: **API implemented** (Go handlers, status flow, emails, tests). The AI pipeline (`backend/src/handlers/pipeline.ts`) and the frontend pages are still stubs. Nothing has been deployed from this branch yet.

## Architecture

```
 NGO staff ──upload──▶ S3 (private: letters/) ──ObjectCreated──▶ Pipeline Lambda
                                                                   │ Textract  (read handwriting)
                                                                   │ Bedrock   (wish, age, gift idea, redact names)
                                                                   │ Rekognition (blur faces)
                                                                   ▼
                          S3 (redacted images) ◀── redacted image    DynamoDB Wishes (PendingReview)
                                  ▲
                          CloudFront (only public path to images)

 React app (Amplify) ──▶ API Gateway (REST, imported from openapi/openapi.yaml:
        │                   Cognito authorizer + body/params validation)
        │                         │
        │                         ▼
        │                  Go Lambdas (one per route) ──▶ DynamoDB
        │                         └──▶ SES (claim: NGO drop-off address; delivery: thank-you)
        └── Cognito user pool (groups: ngo, donor)
```

`openapi/openapi.yaml` is the single source of truth for the API. API Gateway is built from it (`SpecRestApi`), and the Go and TypeScript types are generated from it.

Wish lifecycle (`WishStatus`): `PendingReview` → `Open` → `Claimed` → `GiftReceived` → `Delivered`.

| Concern     | Service                                                                              |
| ----------- | ------------------------------------------------------------------------------------ |
| Hosting     | Amplify                                                                              |
| API         | API Gateway REST from OpenAPI + Lambda (Go, `provided.al2023`, arm64)                |
| Auth        | Cognito user pool, groups `ngo` and `donor`, post-confirmation trigger (Go)          |
| Data        | DynamoDB `Wishes` (GSIs `status-city-index`, `ngoId-status-index`), `NGOs`, `Donors` |
| Storage     | Private S3 bucket (originals, `letters/` prefix); redacted bucket behind CloudFront  |
| AI pipeline | Textract, Bedrock, Rekognition (Lambda on Node 26, TypeScript)                       |
| Email       | SES                                                                                  |
| Cost guard  | AWS Budget, $10/month, emails at 50% / 80% actual and 100% forecast                  |

Region: `ap-south-1`. Everything is one CDK stack: `infra/lib/wish-tree-stack.ts`.

API routes (full contract, schemas and errors in `openapi/openapi.yaml`):

| Method | Path                       | Auth  | Handler         | What it does                                                                |
| ------ | -------------------------- | ----- | --------------- | --------------------------------------------------------------------------- |
| GET    | `/health`                  | none  | `health`        | Liveness check                                                              |
| POST   | `/upload-url`              | ngo   | `uploadUrl`     | Presigned PUT URL for one letter photo (5 min). The storage key isn't shown |
| GET    | `/wishes`                  | none  | `listWishes`    | Wish board: `status` (default `Open`), `city`, `minPrice`, `maxPrice`, page |
| GET    | `/wishes/{wishId}`         | none  | `getWish`       | One public wish. Wishes still in review are a 404                           |
| POST   | `/wishes/{wishId}/claim`   | donor | `claimWish`     | `Open` → `Claimed` (atomic). Emails the donor the NGO drop-off address      |
| GET    | `/ngo/wishes`              | ngo   | `listNgoWishes` | The caller's NGO wishes, optional `status`, paged (review queue, dashboard) |
| GET    | `/ngo/profile`             | ngo   | `getNgoProfile` | The caller's NGO name, city and drop-off address. `404` until set           |
| PUT    | `/ngo/profile`             | ngo   | `putNgoProfile` | Set name, city and drop-off address                                         |
| PUT    | `/wishes/{wishId}/review`  | ngo   | `reviewWish`    | Edit wish text, city, age, gift idea or price while `PendingReview`         |
| POST   | `/wishes/{wishId}/approve` | ngo   | `approveWish`   | `PendingReview` → `Open`                                                    |
| PATCH  | `/wishes/{wishId}/status`  | ngo   | `updateStatus`  | `Claimed` → `GiftReceived` → `Delivered`. Delivered emails the donor        |

How the API behaves:

- **Token.** The frontend must send the Cognito **ID token** (not the access token) as `Authorization: Bearer <idToken>`. The handlers read `cognito:groups`, `email`, `name` and `custom:ngoId`, which only the ID token carries.
- **Groups.** Every confirmed self sign-up is added to `donor` by the post-confirmation trigger. NGO staff are set up by an admin (see Deploy): group `ngo` plus the `custom:ngoId` attribute. Users can read `custom:ngoId` but can't change it; only an admin can. Each handler checks `cognito:groups` and answers `403` for the wrong group, and an `ngo` user without `custom:ngoId` gets `403` ("No NGO is linked to your account yet"). NGOs can only touch their own wishes (`403` otherwise).
- **Claim without a drop-off address.** If the NGO has no profile or no address yet, the claim still succeeds, no email is sent, and the response has `dropOffAvailable: false` plus a `notice` to show the donor. Nothing emails the donor later when the NGO adds the address.
- **Throttling.** Stage: 10 requests/s, burst 20. `POST /wishes/{wishId}/claim` and `POST /upload-url`: 2 requests/s, burst 5. Over the limit, API Gateway answers `429` with code `too_many_requests`. Limits are in `API_THROTTLE` in the stack.
- **Status flow.** `PendingReview` → `Open` → `Claimed` → `GiftReceived` → `Delivered`, one step at a time. Anything else is `409`. Every move is a DynamoDB conditional write on the current status, so two donors can't claim the same wish: the second gets `409`.
- **Privacy.** Public responses are an allowlist: no original letter key, donor, NGO id, child name, school or address. NGO responses never include the original letter key or the donor either. Emails only link redacted images through CloudFront.
- **Emails.** Sent with SES as plain text. If sending fails, the status change still stands and the response says `emailSent: false`. The donor profile is created from the token (`email`, `name`) on the first claim.
- **Uploads.** JPEG or PNG only (Textract and Rekognition accept nothing else). The presigned PUT URL is signed for the returned `Content-Type`; the browser must send exactly that header.
- **Logs.** JSON logs with two-week retention. A redacting handler removes email addresses and fields such as names, letter text, addresses and tokens before anything is written. API access logs hold only request id, time, route, status and latency.
- **Pagination.** `limit` (1 to 50, default 20) and an opaque `cursor`; responses are `{ "data": [...], "meta": { "hasNext", "nextCursor" } }`. Pass `nextCursor` back as `cursor`. Wishes without a price are left out when a price filter is set.
- **Errors.** Always `{ "error": { "code", "message", "details"? } }` with `code` one of `validation_error`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `too_many_requests`, `internal_error`. API Gateway's own validation and auth errors use the same shape.

Contracts with the AI pipeline:

- Uploads land at `letters/{ngoId}/{uploadId}.{jpg|png}` in the private letters bucket. The pipeline creates the wish in `PendingReview` with that `ngoId`.
- A thank-you note is a redacted image the pipeline (or NGO tooling) puts in the redacted bucket at `thank-you/{wishId}/{name}.{jpg|jpeg|png}`. The NGO passes that path as `thankYouNotePath` when marking the wish `Delivered`; the API checks it exists and emails the donor its CloudFront URL.
- Pipeline permissions are explicit: read `letters/*`, write the redacted bucket, `PutItem` on `Wishes`, `GetItem` on `NGOs`, Textract, Rekognition, and `InvokeModel` on the one Bedrock model. If the pipeline needs more, add the exact action in the stack.

## Folders

| Folder                                                   | What's in it                                                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `shared/`                                                | `@wish-tree/shared`: `Wish`, `NGO`, `Donor`, `WishStatus`, API types in `src/api` (generated)  |
| `frontend/`                                              | React + Vite + TS + Tailwind + React Router; 9 placeholder pages in `src/pages`                |
| `openapi/`                                               | `openapi.yaml`, the API contract                                                               |
| `backend/`                                               | Go module: `cmd/<handler>` per Lambda, `internal/` packages; `src/handlers/pipeline.ts` (Node) |
| `scripts/`                                               | `gen-api.sh`, `check-generated.sh`, `check-go.sh`, `seed-demo.sh` (demo data)                  |
| `infra/`                                                 | AWS CDK app (`bin/`) and the single stack (`lib/`)                                             |
| `eslint.config.mjs`, `.prettierrc`, `tsconfig.base.json` | shared tooling config                                                                          |

## Local setup

Prereqs: Node 20+ (`.nvmrc`), npm 10+, Git, Go 1.26+ (backend). Optional: [golangci-lint](https://golangci-lint.run) v2. For deploying: AWS CLI with a configured profile. CDK builds the Go Lambdas with your local Go; without Go it falls back to Docker.

```bash
git clone https://github.com/Cheetos-gif/wish-tree.git
cd wish-tree
npm install
cp .env.example .env        # fill in values; never commit .env
npm run dev                 # frontend at http://localhost:5173
```

The frontend runs without any AWS resources (pages are placeholders). `VITE_*` values in `.env` are only needed once you call the deployed API.

Checks:

- `npm run build`: type-checks every workspace, builds the frontend.
- `npm run lint`: ESLint + Prettier check. `npm run format` fixes formatting.
- `npm run test:go`: `gofmt`, `go vet`, `golangci-lint` (if installed) and `go test -race ./...` for `backend/`.
- `npm run check:generated`: fails if the generated API types are out of date with the spec.
- `npm run synth:check -w infra`: synthesizes the stack with placeholder settings, no AWS account needed. Builds the Go binaries and runs cdk-nag (AwsSolutions) on the template; any finding that isn't fixed or acknowledged fails it.
- `npm run check`: build, lint, Go checks and the generated-types check together.

CI (`.github/workflows/check.yml`) runs `npm run check` and `synth:check` on every pull request, with Node 22 and the Go version from `backend/go.mod`. It has no AWS credentials.

### Changing the API

1. Edit `openapi/openapi.yaml`. Keep to OpenAPI 3.0 features (API Gateway imports 3.0; CDK relabels the file and adds the AWS integrations in `infra/lib/api-definition.ts`).
2. `npm run gen:api` regenerates `backend/internal/api/api.gen.go` (oapi-codegen, types only) and `shared/src/api/openapi.gen.ts` (openapi-typescript). Commit both.
3. A new route needs a handler in `backend/cmd/<operationId>/main.go` and an entry in `apiFunctions` in the stack; synth fails if the two don't match.
4. `WishStatus` in `shared/src/status.ts` must keep the same values as the spec enum; the shared build fails otherwise.

## Deploy

One person deploys the shared dev stack; everyone else points their `.env` at it.

1. Configure credentials: `aws configure sso` (or `aws configure`), set `AWS_PROFILE` in `.env`.
2. Fill the infra values in `.env`: `SES_SENDER_EMAIL`, `BUDGET_ALERT_EMAIL`, `BEDROCK_MODEL_ID`, `BEDROCK_REGION`, `FRONTEND_ORIGIN`, and in the SES sandbox `SES_SANDBOX_RECIPIENTS`. `FRONTEND_ORIGIN` is exactly one origin (no list, no `*`); it is the only origin API CORS and the letters bucket CORS allow, so local dev and the Amplify site can't both work against one deploy.
3. Once per account/region: `npm run bootstrap -w infra` (CDK bootstrap for `ap-south-1`).
4. `npm run deploy`. Approve the IAM changes.
5. Confirm the emails AWS sends: the SES sender verification and the Budgets subscription.
6. Email (SES). New accounts are in the SES sandbox: mail only goes to verified addresses. Either verify each demo donor address (SES console → Identities → Create identity → Email address, then click the link) and list them in `SES_SANDBOX_RECIPIENTS` so the Lambdas may send to them, or request production access (SES console → Account dashboard → Request production access; AWS usually answers within a day). Lambdas may send only from `SES_SENDER_EMAIL`.
7. Bedrock: in the Bedrock console (region `BEDROCK_REGION`) → Model access, enable the model in `BEDROCK_MODEL_ID`. The pipeline may invoke only that foundation model. A cross-region inference profile id (`us.`/`apac.` prefix) needs a policy change in the stack.
8. Copy the stack outputs into `.env` (`ApiUrl` → `VITE_API_URL`, `UserPoolId` → `VITE_COGNITO_USER_POOL_ID`, `UserPoolClientId` → `VITE_COGNITO_CLIENT_ID`, `CdnUrl` → `VITE_CDN_URL`).
9. Frontend hosting: the stack creates the Amplify app and its `main` branch with the `VITE_*` variables preset. Connect the GitHub repo in the Amplify console (the build spec is `frontend/amplify.yml`), then set `FRONTEND_ORIGIN` to the Amplify URL and redeploy so CORS allows it.
10. NGO staff and demo data: `STAGE=dev ./scripts/seed-demo.sh seed` writes three sample NGOs and twelve sample wishes in every status, with drawn sample pictures (no real children or letters). The staff member signs up in the app, then `STAGE=dev ./scripts/seed-demo.sh link <their email> demo-ngo-1` sets `custom:ngoId`, adds them to `ngo` and removes them from `donor`. They sign in again to get the new token. An NGO can also set its own name, city and address with `PUT /ngo/profile`.
11. Smoke test: `curl <ApiUrl>health`.

Notes:

- The letters bucket and its S3 access-log bucket are `RETAIN` (children's data and its audit trail); other resources are `DESTROY` so `cdk destroy` cleans up. All three tables have point-in-time recovery.
- Lambda concurrency: the API Lambdas are bounded by the API throttling above. `PIPELINE_RESERVED_CONCURRENCY` caps the pipeline, but AWS keeps at least 100 unreserved, so new accounts with a total limit of 10 can't reserve any. Leave it empty there.

## Security review

`synth:check` runs cdk-nag. Findings we fixed: least-privilege IAM with explicit actions (no `grant*` wildcards), SES scoped to the sender identity, Bedrock scoped to one model, PITR on all tables, S3 access logs for both buckets, API access logs, optional TOTP MFA, latest Node runtime. Findings we accepted, with the reason in `acceptNagFindings()` in the stack:

| Rule            | Why it is accepted                                                                      |
| --------------- | --------------------------------------------------------------------------------------- |
| IAM4 (Lambda)   | `AWSLambdaBasicExecutionRole` only writes CloudWatch Logs                               |
| IAM4 (API)      | API Gateway's account role for access logs, the documented managed policy               |
| IAM5            | `letters/*`, `thank-you/*`, redacted `*` prefixes; Textract and Rekognition need `*`    |
| COG2            | MFA is optional so demo donors can sign up; NGO staff should turn it on                 |
| COG8            | Cognito Plus is billed per user, over the $10 budget                                    |
| APIG2           | Request validators are in the OpenAPI definition, which cdk-nag can't see               |
| APIG3, CFR2     | WAF costs more than the budget; throttling limits abuse instead                         |
| APIG6           | Execution logs can hold request bodies and can't get a retention; access logs are on    |
| CFR1            | No country restriction needed for redacted images                                       |
| CFR3            | CloudFront standard logs need an ACL bucket; the origin bucket has S3 access logs       |
| CFR4            | The default `cloudfront.net` certificate can't set a minimum TLS; needs a custom domain |
| S1 (log bucket) | The access-log bucket doesn't log itself                                                |

The IAM policies were not validated with IAM Access Analyzer (no AWS account access while building this), so review them before the first deploy. Presigned PUT URLs can't limit the upload size; the pipeline should reject oversized images.
