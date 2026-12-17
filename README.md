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

| Concern     | Service                                                                             |
| ----------- | ----------------------------------------------------------------------------------- |
| Hosting     | Amplify                                                                             |
| API         | API Gateway REST from OpenAPI + Lambda (Go, `provided.al2023`, arm64)               |
| Auth        | Cognito user pool, groups `ngo` and `donor`                                         |
| Data        | DynamoDB `Wishes` (GSI `status-city-index`), `NGOs`, `Donors`                       |
| Storage     | Private S3 bucket (originals, `letters/` prefix); redacted bucket behind CloudFront |
| AI pipeline | Textract, Bedrock, Rekognition (Lambda on Node 22, TypeScript)                      |
| Email       | SES                                                                                 |
| Cost guard  | AWS Budget, $10/month, emails at 50% / 80% actual and 100% forecast                 |

Region: `ap-south-1`. Everything is one CDK stack: `infra/lib/wish-tree-stack.ts`.

API routes (full contract, schemas and errors in `openapi/openapi.yaml`):

| Method | Path                       | Auth  | Handler        | What it does                                                                |
| ------ | -------------------------- | ----- | -------------- | --------------------------------------------------------------------------- |
| GET    | `/health`                  | none  | `health`       | Liveness check                                                              |
| POST   | `/upload-url`              | ngo   | `uploadUrl`    | Presigned PUT URL for one letter photo (5 min). The storage key isn't shown |
| GET    | `/wishes`                  | none  | `listWishes`   | Wish board: `status` (default `Open`), `city`, `minPrice`, `maxPrice`, page |
| GET    | `/wishes/{wishId}`         | none  | `getWish`      | One public wish. Wishes still in review are a 404                           |
| POST   | `/wishes/{wishId}/claim`   | donor | `claimWish`    | `Open` → `Claimed` (atomic). Emails the donor the NGO drop-off address      |
| PUT    | `/wishes/{wishId}/review`  | ngo   | `reviewWish`   | Edit wish text, city, age, gift idea or price while `PendingReview`         |
| POST   | `/wishes/{wishId}/approve` | ngo   | `approveWish`  | `PendingReview` → `Open`                                                    |
| PATCH  | `/wishes/{wishId}/status`  | ngo   | `updateStatus` | `Claimed` → `GiftReceived` → `Delivered`. Delivered emails the donor        |

How the API behaves:

- **Groups.** API Gateway checks the Cognito token. Each handler then checks the `cognito:groups` claim and answers `403` for the wrong group. An NGO is identified by the `custom:ngoId` claim, or by the user's `sub` when that claim isn't set; the NGO record in the `NGOs` table uses the same id. NGOs can only touch their own wishes (`403` otherwise).
- **Status flow.** `PendingReview` → `Open` → `Claimed` → `GiftReceived` → `Delivered`, one step at a time. Anything else is `409`. Every move is a DynamoDB conditional write on the current status, so two donors can't claim the same wish: the second gets `409`.
- **Privacy.** Public responses are an allowlist: no original letter key, donor, NGO id, child name, school or address. NGO responses never include the original letter key or the donor either. Emails only link redacted images through CloudFront.
- **Emails.** Sent with SES as plain text. If sending fails, the status change still stands and the response says `emailSent: false`. The donor profile is created from the token (`email`, `name`) on the first claim.
- **Pagination.** `limit` (1 to 50, default 20) and an opaque `cursor`; responses are `{ "data": [...], "meta": { "hasNext", "nextCursor" } }`. Pass `nextCursor` back as `cursor`. Wishes without a price are left out when a price filter is set.
- **Errors.** Always `{ "error": { "code", "message", "details"? } }` with `code` one of `validation_error`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `internal_error`. API Gateway's own validation and auth errors use the same shape.

Contracts with the AI pipeline:

- Uploads land at `letters/{ngoId}/{uploadId}.{jpg|png|webp|heic}` in the private letters bucket. The pipeline creates the wish in `PendingReview` with that `ngoId`.
- A thank-you note is a redacted image the pipeline (or NGO tooling) puts in the redacted bucket at `thank-you/{wishId}/{name}.{jpg|jpeg|png|webp}`. The NGO passes that path as `thankYouNotePath` when marking the wish `Delivered`; the API checks it exists and emails the donor its CloudFront URL.

## Folders

| Folder                                                   | What's in it                                                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `shared/`                                                | `@wish-tree/shared`: `Wish`, `NGO`, `Donor`, `WishStatus`, API types in `src/api` (generated)  |
| `frontend/`                                              | React + Vite + TS + Tailwind + React Router; 9 placeholder pages in `src/pages`                |
| `openapi/`                                               | `openapi.yaml`, the API contract                                                               |
| `backend/`                                               | Go module: `cmd/<handler>` per Lambda, `internal/` packages; `src/handlers/pipeline.ts` (Node) |
| `scripts/`                                               | `gen-api.sh`, `check-generated.sh`, `check-go.sh`                                              |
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
- `npm run synth:check -w infra`: synthesizes the stack with placeholder settings, no AWS account needed. Builds the Go binaries.
- `npm run check`: build, lint, Go checks and the generated-types check together.

### Changing the API

1. Edit `openapi/openapi.yaml`. Keep to OpenAPI 3.0 features (API Gateway imports 3.0; CDK relabels the file and adds the AWS integrations in `infra/lib/api-definition.ts`).
2. `npm run gen:api` regenerates `backend/internal/api/api.gen.go` (oapi-codegen, types only) and `shared/src/api/openapi.gen.ts` (openapi-typescript). Commit both.
3. A new route needs a handler in `backend/cmd/<operationId>/main.go` and an entry in `apiFunctions` in the stack; synth fails if the two don't match.
4. `WishStatus` in `shared/src/status.ts` must keep the same values as the spec enum; the shared build fails otherwise.

## Deploy

One person deploys the shared dev stack; everyone else points their `.env` at it.

1. Configure credentials: `aws configure sso` (or `aws configure`), set `AWS_PROFILE` in `.env`.
2. Fill the infra values in `.env`: `SES_SENDER_EMAIL`, `BUDGET_ALERT_EMAIL`, `BEDROCK_MODEL_ID`, `BEDROCK_REGION`, `FRONTEND_ORIGIN`.
3. Once per account/region: `npm run bootstrap -w infra` (CDK bootstrap for `ap-south-1`).
4. `npm run deploy`. Approve the IAM changes.
5. Confirm the emails AWS sends: the SES sender verification and the Budgets subscription. In the SES sandbox, recipient addresses must be verified too.
6. In the Bedrock console enable access to the model named in `BEDROCK_MODEL_ID` (in `BEDROCK_REGION`).
7. Copy the stack outputs into `.env` (`ApiUrl` → `VITE_API_URL`, `UserPoolId` → `VITE_COGNITO_USER_POOL_ID`, `UserPoolClientId` → `VITE_COGNITO_CLIENT_ID`, `CdnUrl` → `VITE_CDN_URL`).
8. Frontend hosting: the stack creates the Amplify app and its `main` branch with the `VITE_*` variables preset. Connect the GitHub repo in the Amplify console (the build spec is `frontend/amplify.yml`), then set `FRONTEND_ORIGIN` to the Amplify URL and redeploy so CORS allows it.
9. Smoke test: `curl <ApiUrl>health`.

Notes: the letters bucket is `RETAIN` (it holds children's data); other resources are `DESTROY` so `cdk destroy` cleans up. Create Cognito users in the `ngo` / `donor` groups from the console until sign-up logic exists. For each NGO user, add an item to the `NGOs` table with `ngoId` set to that user's `sub`, plus `name`, `city`, `address` and `contactEmail`: the claim email sends donors that address.
