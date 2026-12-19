# Wish Tree

Built for **Winter Hacks** (WeMakeDevs x AWS Builder Center).

NGO staff upload photos of children's handwritten wish letters. An AWS pipeline reads the letter (Bedrock vision for Hindi and English handwriting), pulls out the wish, age and a gift idea, hides names and blurs faces. NGO staff check each wish against the original letter and publish it, or turn it down. Donors browse a public wish board in English or Hindi, grant a wish and send the gift to the NGO. The NGO marks the gift received and delivered and uploads a thank-you note. The donor gets an email when they claim and when the gift is delivered.

> Status: **deployed (dev stage)** at https://wish-tree.upayan.dev. The API, web app, infrastructure and AI pipeline are implemented. The stack runs in AWS account 936274645053, region `ap-southeast-2`. A merge to `main` deploys by itself (see Deploy). Open points: CloudFront needs AWS account verification (issue #28, so images use `CDN_MODE=api` for now), and there is no `prod` stage yet.

## Architecture

```
 NGO staff ──upload──▶ S3 (private: letters/) ──ObjectCreated──▶ Pipeline Lambda
                                                                   │ Bedrock   (read Hindi/English handwriting,
                                                                   │            wish, age, gift idea, redact names)
                                                                   │ Rekognition (blur faces)
                                                                   ▼
                          S3 (redacted images) ◀── redacted image    DynamoDB Wishes (PendingReview)
                                  ▲
                          CloudFront, or the image API when CDN_MODE=api (only public path to images)

 React app (Amplify) ──▶ API Gateway (REST, imported from openapi/openapi.yaml:
        │                   Cognito authorizer + body/params validation)
        │                         │
        │                         ▼
        │                  Go Lambdas (one per route) ──▶ DynamoDB
        │                         └──▶ SES (claim: NGO drop-off address; delivery: thank-you)
        └── Cognito user pool (groups: ngo, donor)
```

`openapi/openapi.yaml` is the single source of truth for the API. API Gateway is built from it (`SpecRestApi`), and the Go and TypeScript types are generated from it.

Wish lifecycle (`WishStatus`): `PendingReview` → `Open` → `Claimed` → `GiftReceived` → `Delivered`, or `PendingReview` → `Rejected` when the NGO turns a letter down.

| Concern     | Service                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| Hosting     | Amplify                                                                                                   |
| API         | API Gateway REST from OpenAPI + Lambda (Go, `provided.al2023`, arm64)                                     |
| Auth        | Cognito user pool, groups `ngo` and `donor`, post-confirmation trigger (Go)                               |
| Data        | DynamoDB wishes (GSIs `status-city-index`, `ngoId-status-index`, `donorId-claimedAt-index`), NGOs, donors |
| Storage     | Private S3 bucket (originals, `letters/` prefix); redacted bucket behind CloudFront or the image API      |
| AI pipeline | Bedrock, Rekognition (Lambda on Node, TypeScript, `backend/src/handlers/pipeline/`)                       |
| Email       | SES                                                                                                       |
| Cost guard  | AWS Budget, $10/month, emails at 50% / 80% actual and 100% forecast                                       |

Everything is one CDK stack per stage, `WishTree-<stage>` (`infra/lib/wish-tree-stack.ts`). The region defaults to `ap-south-1` and every fixed name has the stage in it (`wish-tree-dev-wishes`), so `dev` and `prod` can share an account. See Deploy for the settings.

API routes (full contract, schemas and errors in `openapi/openapi.yaml`):

| Method | Path                       | Auth  | Handler         | What it does                                                                     |
| ------ | -------------------------- | ----- | --------------- | -------------------------------------------------------------------------------- |
| GET    | `/health`                  | none  | `health`        | Liveness check                                                                   |
| POST   | `/upload-url`              | ngo   | `uploadUrl`     | Presigned POST form for one letter or thank-you photo (10 MB cap, 5 min)         |
| GET    | `/wishes`                  | none  | `listWishes`    | Wish board: `status` (default `Open`), `city`, `minPrice`, `maxPrice`, page      |
| GET    | `/wishes/{wishId}`         | none  | `getWish`       | One public wish. Wishes in review or turned down are a 404                       |
| POST   | `/wishes/{wishId}/claim`   | donor | `claimWish`     | `Open` → `Claimed` (atomic). Emails the donor the NGO drop-off address           |
| GET    | `/me/wishes`               | donor | `listMyWishes`  | The caller's claimed wishes, newest first, paged                                 |
| GET    | `/me/wishes/{wishId}`      | donor | `getMyWish`     | One of the caller's claimed wishes, with its progress                            |
| GET    | `/ngo/wishes`              | ngo   | `listNgoWishes` | The caller's NGO wishes, optional `status`, paged (review queue, dashboard)      |
| GET    | `/ngo/wishes/{wishId}`     | ngo   | `getNgoWish`    | One wish for review, with a 5-minute link to the original letter while in review |
| GET    | `/ngo/profile`             | ngo   | `getNgoProfile` | The caller's NGO name, city and drop-off address. `404` until set                |
| PUT    | `/ngo/profile`             | ngo   | `putNgoProfile` | Set them. A new address is queued (SQS) for email to donors of `Claimed` wishes  |
| PUT    | `/wishes/{wishId}/review`  | ngo   | `reviewWish`    | Edit wish text, city, age, gift idea or price while `PendingReview`              |
| POST   | `/wishes/{wishId}/approve` | ngo   | `approveWish`   | `PendingReview` → `Open`                                                         |
| POST   | `/wishes/{wishId}/reject`  | ngo   | `rejectWish`    | `PendingReview` → `Rejected` with a reason. Deletes the original letter          |
| PATCH  | `/wishes/{wishId}/status`  | ngo   | `updateStatus`  | `Claimed` → `GiftReceived` → `Delivered`. `Delivered` emails the donor           |

How the API behaves:

- **Token.** The frontend must send the Cognito **ID token** (not the access token) as `Authorization: Bearer <idToken>`. The handlers read `cognito:groups`, `email`, `name` and `custom:ngoId`, which only the ID token carries.
- **Groups.** Every confirmed self sign-up is added to `donor` by the post-confirmation trigger. NGO staff are set up by an admin (see Deploy): group `ngo` plus the `custom:ngoId` attribute. Users can read `custom:ngoId` but can't change it; only an admin can. Each handler checks `cognito:groups` and answers `403` for the wrong group, and an `ngo` user without `custom:ngoId` gets `403` ("No NGO is linked to your account yet"). NGOs can only touch their own wishes (`403` otherwise).
- **Claim without a drop-off address.** If the NGO has no profile or no address yet, the claim still succeeds, no email is sent, and the response has `dropOffAvailable: false` plus a `notice` to show the donor. When the NGO later saves its address with `PUT /ngo/profile`, donors of its `Claimed` wishes get it by email.
- **Throttling.** Stage: 10 requests/s, burst 20. `POST /wishes/{wishId}/claim` and `POST /upload-url`: 2 requests/s, burst 5. Over the limit, API Gateway answers `429` with code `too_many_requests`. Limits are in `API_THROTTLE` in the stack.
- **Status flow.** `PendingReview` → `Open` → `Claimed` → `GiftReceived` → `Delivered`, one step at a time, or `PendingReview` → `Rejected`. Anything else is `409`. Every move is a DynamoDB conditional write on the current status, so two donors can't claim the same wish: the second gets `409`.
- **Privacy.** Public responses are an allowlist: no original letter key, donor, NGO id, child name, school or address. NGO responses never include the original letter key or the donor either. Emails only link redacted images through CloudFront.
- **Emails.** Sent with SES as plain text. If sending fails, the status change still stands and the response says `emailSent: false`. The donor profile is created from the token (`email`, `name`) on the first claim.
- **Uploads.** Staff pick JPEG or PNG photos. Before upload the browser turns each photo upright from its EXIF orientation, caps the longest side at 2048 px and re-encodes it as a JPEG at quality 85, which drops all EXIF (location, device, time). A photo it cannot decode fails on screen. `POST /upload-url` returns a presigned POST form whose policy pins the key, the content type (`image/jpeg` for every prepared photo) and a 10 MB size cap, so S3 itself refuses anything else. The browser posts every form field, then the file last. Why 2048 px and quality 85, and why this is not a server-side step: issue #21.
- **Original letters.** Only the owning NGO sees one, through `GET /ngo/wishes/{wishId}` while the wish is in review: a presigned GET link that lasts 5 minutes and is sent with `Cache-Control: no-store`. Turning a letter down deletes the original.
- **City names.** Tidied on review and approve and in the board filter (trimmed, single spaces, each word capitalized), so `new delhi` finds `New Delhi`.
- **Logs.** JSON logs with two-week retention. A redacting handler removes email addresses and fields such as names, letter text, addresses and tokens before anything is written. API access logs hold only request id, time, route, status and latency.
- **Pagination.** `limit` (1 to 50, default 20) and an opaque `cursor`; responses are `{ "data": [...], "meta": { "hasNext", "nextCursor" } }`. Pass `nextCursor` back as `cursor`. Wishes without a price are left out when a price filter is set.
- **Errors.** Always `{ "error": { "code", "message", "details"? } }` with `code` one of `validation_error`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `too_many_requests`, `internal_error`. API Gateway's own validation and auth errors use the same shape.

Contracts with the AI pipeline:

- Uploads land at `letters/{ngoId}/{uploadId}.{jpg|png}` in the private letters bucket. The pipeline creates the wish in `PendingReview` with that `ngoId`.
- Thank-you notes go through the same private bucket: `POST /upload-url` with `purpose: thankYou` and the `wishId` returns a form for `thank-you/{ngoId}/{wishId}/{uploadId}.{ext}` and the path where the pipeline must write the redacted copy (`thank-you/{wishId}/{uploadId}.{ext}` in the redacted bucket). The NGO passes that path as `thankYouNotePath` when marking the wish `Delivered`. If the redacted copy is not there yet, the API answers `409 note_not_ready` and changes nothing; the web app then offers to mark it delivered without the note.
- Keys whose upload id starts with `demo-` come from `scripts/seed-demo.sh`, which writes their wishes itself. The pipeline must skip them.
- The full contract is the comment at the top of `backend/src/handlers/pipeline.ts`.
- Pipeline permissions are explicit: read `letters/*`, write the redacted bucket, `PutItem` on `Wishes`, `GetItem` on `NGOs`, Rekognition, and `InvokeModel` on the one Bedrock model. If the pipeline needs more, add the exact action in the stack.

## Web app

React 18, Vite, TypeScript, Tailwind and React Router, in `frontend/`. Mobile first, large text, plain words, one main action per screen.

| Route                        | Who   | Page                                                                  |
| ---------------------------- | ----- | --------------------------------------------------------------------- |
| `/`                          | all   | Wish board, filter by city and price band                             |
| `/wishes/:wishId`            | all   | One wish; donors grant it after a confirm step                        |
| `/sign-in`                   | all   | Sign in, sign up, confirm email, forgot password, new password, MFA   |
| `/wishes/:wishId/claimed`    | donor | Thank you, where to send the gift, what happens next                  |
| `/my-wishes`                 | donor | Wishes I granted                                                      |
| `/wishes/:wishId/status`     | donor | Progress of one wish, and the thank-you note when delivered           |
| `/ngo`                       | ngo   | Dashboard: counts by status, next steps                               |
| `/ngo/upload`                | ngo   | Upload letter photos (several at once, progress, retry)               |
| `/ngo/wishes`                | ngo   | Letters by status (to check, on the board, granted, delivered, ...)   |
| `/ngo/wishes/:wishId/review` | ngo   | Original letter next to the redacted card; edit, publish or turn down |
| `/ngo/wishes/:wishId`        | ngo   | A granted wish: gift received, thank-you note upload, delivered       |
| `/ngo/profile`               | ngo   | NGO name, city and drop-off address                                   |

How it is built:

- **Auth.** `amazon-cognito-identity-js` (SRP, so the password never leaves the browser). The API gets the Cognito ID token. Tokens are kept in `sessionStorage` (gone when the tab closes), never `localStorage`. Routes are guarded by group; the API checks the group again.
- **API client.** `openapi-fetch` typed from the generated `shared/src/api/openapi.gen.ts`, with React Query for caching and retries. Uploads use the presigned POST form with XHR for progress.
- **Languages.** English and Hindi with `react-i18next` (`src/i18n/en.ts`, `hi.ts`); the switch is in the header and the choice is remembered. The Hindi text needs a check by a native speaker.
- **Accessibility.** WCAG AA contrast (darker berry shades for text and buttons), 44 px tap targets, visible focus, a skip link, labelled fields with hints and errors linked by `aria-describedby`, focus moves to each new page title, reduced motion respected. axe-core runs on every page in the tests; colour contrast was checked by hand against the palette because jsdom can't compute it.
- **Speed.** Each route is its own chunk, so donors never download the NGO screens. Fonts are self-hosted.
- **Security.** No `dangerouslySetInnerHTML`. Images show only from the CDN (redacted) or, for the original letter, an `https` S3 link from the API; anything else is dropped. Sign-in redirects only go to same-site paths. Amplify sends a strict Content Security Policy (no inline script or style; only the stack's API, Cognito, CDN and letters bucket) plus HSTS, `nosniff`, `X-Frame-Options: DENY` and a strict referrer policy (`infra/lib/security-headers.ts`).

## Folders

| Folder                                                   | What's in it                                                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `shared/`                                                | `@wish-tree/shared`: `Wish`, `NGO`, `Donor`, `WishStatus`, API types in `src/api` (generated)  |
| `frontend/`                                              | React web app (see Web app); tests in `src/test`, Compose end-to-end test in `e2e/`            |
| `openapi/`                                               | `openapi.yaml`, the API contract                                                               |
| `backend/`                                               | Go module: `cmd/<handler>` per Lambda, `internal/` packages; `src/handlers/pipeline.ts` (Node) |
| `scripts/`                                               | `gen-api.mjs`, `check-go.mjs`, `local*.mjs` (Node), `seed-demo.sh` (AWS demo data, Bash)       |
| `infra/`                                                 | AWS CDK app (`bin/`), the stack, settings and security headers (`lib/`)                        |
| `amplify.yml`                                            | Amplify Hosting build for the monorepo                                                         |
| `Dockerfile`, `compose.yaml`, `Makefile`, `docker/local` | The offline development stack (see Run it locally)                                             |
| `eslint.config.mjs`, `.prettierrc`, `tsconfig.base.json` | shared tooling config                                                                          |
| `.github/`                                               | `CODEOWNERS` (who reviews what) and the `check.yml` pull request workflow                      |
| `AGENTS.md`                                              | Rules for AI coding agents: golden rules, checks, conventions                                  |

## Who owns what

`.github/CODEOWNERS` is the source of truth. GitHub asks the owner of a path to review every pull request that touches it.

| Area              | Paths                                                               | Owner                        |
| ----------------- | ------------------------------------------------------------------- | ---------------------------- |
| Frontend          | `frontend/`, `amplify.yml`                                          | @Cheetos-gif                 |
| Backend and infra | `backend/`, `infra/`, `openapi/`, `scripts/`, `shared/`, `.github/` | @upayanmazumder, @swayam5342 |
| AI pipeline       | `backend/src/handlers/`                                             | @RK-NerdyBirdy               |

`openapi/openapi.yaml` and `shared/src/status.ts` change both sides, so the frontend and the backend owners both review them.

Work in your own area. A change outside it adds a required reviewer, which is fine when the change needs it.

Issues carry a severity label (`P0-blocker` to `P3-low`) and one `area:` label, so you can filter the list to your own work. AI coding agents: read [`AGENTS.md`](AGENTS.md).

## Run it locally (offline)

The whole app runs on your machine with Docker: the web app, the Go API and local stand-ins for DynamoDB (DynamoDB Local), S3 (SeaweedFS), SQS (ElasticMQ) and email (Mailpit). It needs no AWS account, credentials or paid API, and it never reads the root `.env`.

**To run the stack** you only need Docker Desktop (Windows, macOS) or Docker Engine (Linux) with Linux containers and Docker Compose 2.24.0 or newer. GNU Make is optional: every `make` target is one `docker compose` command. On Windows, run them in PowerShell or Command Prompt; WSL and Git Bash are not needed. The images are published for x86-64 and ARM64 (Apple silicon, Windows on ARM, Linux ARM64).

```bash
git clone https://github.com/Cheetos-gif/wish-tree.git
cd wish-tree
make up        # or: docker compose up --build --detach --wait web api
```

The first start downloads images and packages, so it needs the internet; after that it runs offline. Then open:

| What        | Address                                                    |
| ----------- | ---------------------------------------------------------- |
| Web app     | http://localhost:5173                                      |
| API         | http://localhost:8080 (the web app reaches it as `/api`)   |
| Email inbox | http://localhost:8025 (Mailpit: every email the app sends) |
| S3          | http://localhost:8333 (only for upload and review links)   |

**Signing in.** The sign-in page lists five sample accounts instead of a password form: two donors (`donor@local.test`, `donor2@local.test`) and staff of the three sample NGOs (`ngo1@local.test` to `ngo3@local.test`). Pick one and sign in. A banner on every page, in English and Hindi, says this is the local test version. Sign-up, email confirmation, password reset and MFA are Cognito features and exist only in a deployed stack.

**The AI step does not run locally.** Reading letters (Textract), finding faces (Rekognition) and writing the wish card (Bedrock) need AWS. An NGO upload goes through the real presigned form (same type, size and key checks) into the local private bucket, and the upload page says no wish will be made from it. The sample wishes already have their redacted pictures. Marking a wish delivered with a new thank-you photo answers "note not ready", because no redacted copy is made; the sample Delivered wish shows its existing thank-you picture.

Commands (the same on Linux, macOS and Windows):

| Command                              | Docker Compose equivalent                                               | What it does                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `make up`                            | `docker compose up --build --detach --wait web api`                     | Start in the background; returns when the web app and API are healthy                      |
| `make dev`                           | `docker compose up --build web api`                                     | Same, in the foreground; Ctrl+C stops it                                                   |
| `make down`                          | `docker compose down`                                                   | Stop; keeps all local data                                                                 |
| `make logs` / `make status`          | `docker compose logs --follow web api` / `docker compose ps`            | Follow the logs / list the containers                                                      |
| `make seed`                          | `docker compose run --rm --build init node scripts/local-init.mjs seed` | Insert missing sample data again; never overwrites                                         |
| `make doctor`                        | `docker version`, `docker compose version`, `docker compose config`     | Check Docker, the Compose version and `compose.yaml`                                       |
| `make setup`                         | `docker compose build web api init`                                     | Build the images without starting                                                          |
| `make check`                         | `docker compose run --build --rm --no-deps checks`                      | Every repository check (`pnpm check` and the offline synth) in a container with no network |
| `make reset CONFIRM=wish-tree-local` | `docker compose down --volumes`, then `make up`                         | Delete all local data of this stack and start again                                        |

`make` adds `--project-name wish-tree-local`. Without Make or Docker Compose on the command line, `pnpm dev` (and `node scripts/local.mjs up`, `down`, `seed` or `doctor`) runs the same commands.

- **Your data stays.** Claims, NGO edits, sign-ins, uploads and emails live in Docker volumes and survive `make down`, restarts and `make up`. Starting again only adds sample data that is missing; it never overwrites a change or brings back a letter an NGO turned down. Only `make reset CONFIRM=wish-tree-local` deletes it.
- **Hot reload.** Edits in `frontend/src` and `shared/src` reload the page; edits to Go files or `openapi/openapi.yaml` rebuild and restart the API (Air). Both watch by polling, so they work through Docker Desktop's file sharing. Changes to `package.json`, the lockfile, `go.mod` or the Vite config need `make up` to rebuild the images.
- **Docker Desktop file sharing.** The checkout must be in a folder Docker Desktop shares (by default your home folder on macOS and any drive on Windows with the WSL 2 backend).
- **Ports.** Everything listens on 127.0.0.1 only. If a port is taken, choose another for that command: `make up LOCAL_WEB_PORT=5174` (also `LOCAL_API_PORT`, `LOCAL_S3_PORT`, `LOCAL_MAIL_PORT`). With plain Compose, set the same variables in the environment. Keep using the same web and S3 ports afterwards: the stored sample picture links and sign-ins belong to the address they were made for, and the API refuses to start on a different one until you `make reset`.

**For editing and native tests** you also need the tools in Local setup below. `make gen` (`pnpm gen:api`) needs Node, pnpm and Go. `make smoke` (`pnpm test:local`) needs Node, pnpm and Playwright Chromium (`pnpm --filter @wish-tree/frontend exec playwright install chromium`); it starts a separate Compose project, `wish-tree-smoke`, on ports 15173, 18080, 18333 and 18025, tests sign-in, claims, emails, the NGO review, uploads and restarts in a browser, and deletes only that project's containers and volumes at the end.

## Local setup

Prereqs: Node 22.13+ (`.nvmrc` pins 22.24.0), pnpm 11.28.6 (`corepack enable` or `npm install -g pnpm@11.28.6`), Git, Go 1.26+ (backend) with a C compiler for the race tests. Optional: [golangci-lint](https://golangci-lint.run) v2.14.0. For deploying: AWS CLI with a configured profile. CDK builds the Go Lambdas with your local Go; without Go it falls back to Docker.

```bash
git clone https://github.com/Cheetos-gif/wish-tree.git
cd wish-tree
pnpm install --frozen-lockfile
```

Checks (the root `pnpm-lock.yaml` is the only lockfile):

- `pnpm build`: type-checks every workspace, builds the frontend.
- `pnpm lint`: ESLint + Prettier check. `pnpm format` fixes formatting.
- `pnpm test`: the web app tests (Vitest, Testing Library, axe-core) and the infra settings tests. The photo tests (`*.browser.test.ts`) run in a real Chromium through Playwright: run `pnpm --filter @wish-tree/frontend exec playwright install chromium` once, or have Google Chrome installed.
- `pnpm test:tooling`: tests for the Node scripts in `scripts/`.
- `pnpm test:go`: `gofmt`, `go vet`, `golangci-lint` (if installed) and `go test -race ./...` for `backend/`. Without a C compiler it fails and points to `make check`.
- `pnpm check:generated`: fails if the generated API types are out of date with the spec. It generates into a temporary folder and never changes your checkout.
- `pnpm --filter @wish-tree/infra synth:check`: synthesizes a `dev` and a `prod` stack with placeholder settings, no AWS account needed. Builds the Go binaries, runs cdk-nag (AwsSolutions) and fails on any unacknowledged finding or on a resource name the two stages would share.
- `pnpm check`: build, lint, tests, tooling tests, Go checks and the generated-types check together.

CI (`.github/workflows/check.yml`) runs on every pull request with Node from `.nvmrc` and Go 1.26.4, and has no AWS credentials. On Linux it runs `pnpm check` (Go tests with `-race`) and `synth:check`. On Linux, macOS and Windows it runs the tooling tests, the TypeScript build, the generated-type check and `go test ./...`. A separate Linux job runs `pnpm test:local` against an isolated Compose project.

### Changing the API

1. Edit `openapi/openapi.yaml`. Keep to OpenAPI 3.0 features (API Gateway imports 3.0; CDK relabels the file and adds the AWS integrations in `infra/lib/api-definition.ts`).
2. `pnpm gen:api` regenerates `backend/internal/api/api.gen.go` (oapi-codegen, types only) and `shared/src/api/openapi.gen.ts` (openapi-typescript). Commit both.
3. A new route needs a handler in `backend/cmd/<operationId>/main.go` and an entry in `apiFunctions` in the stack; synth fails if the two don't match.
4. `WishStatus` in `shared/src/status.ts` must keep the same values as the spec enum; the shared build fails otherwise.

## Deploy

**Automatic deploys.** A merge to `main` runs `check` again on the merge commit. When it passes, `.github/workflows/deploy.yml` deploys the stack (`cdk deploy`) and then the web app (Amplify). GitHub signs in to AWS with OIDC roles (`wish-tree-github-infra-deploy`, `wish-tree-github-deploy`), limited to the `main` branch. The deploy settings (emails, region, Bedrock model) are in the SSM parameter `/wish-tree/dev/config`, not in the repo. Every pull request runs `check` first. To make `main` safe, a repo admin should require a pull request and these checks in the branch protection rules: `check`, `workflow lint`, `native (ubuntu-latest)`, `native (macos-latest)`, `native (windows-latest)` and `offline stack smoke test (Compose)`.

One person deploys the shared dev stack by hand the first time; everyone else points their `.env` at it.

1. Configure credentials: `aws configure sso` (or `aws configure`), set `AWS_PROFILE` in `.env`.
2. Fill the infra values in `.env` (all listed in `.env.example`):
   - `STAGE` (default `dev`): names the stack `WishTree-<stage>` and every fixed resource name, so stages can share an account.
   - `WISH_TREE_REGION` (default `ap-south-1`; `.env.example` sets `ap-southeast-2`). The stack ignores `AWS_REGION`, so a CLI profile can't move it by accident. A project from "Sign up for AWS (new)" is locked to one region (Sydney for India), so use that region there.
   - `SES_SENDER_EMAIL`, `BUDGET_ALERT_EMAIL`, and in the SES sandbox `SES_SANDBOX_RECIPIENTS`.
   - `BEDROCK_MODEL_ID` and `BEDROCK_REGION` (default: the stack region). The model must accept images: the pipeline has Bedrock read the handwriting, because Textract is not available on the AWS Free plan. `.env.example` uses `amazon.nova-pro-v1:0` (in-region in Sydney). An id that starts with `in.`, `apac.`, `us.`, `eu.` or `global.` is a cross-region inference profile; the stack then allows the profile and its model in any region of that geography. Read the account limits below first: on an account from the new AWS experience, use a plain model id.
   - `FRONTEND_ORIGIN`: exactly one origin (no list, no `*`). It is the only origin API CORS and the letters bucket CORS allow, so local dev and the Amplify site can't both work against one deploy.
   - `AMPLIFY_BRANCH` (default `main`).
3. Once per account and region: `pnpm --filter @wish-tree/infra bootstrap`.
4. `pnpm run deploy`. Approve the IAM changes.
5. Confirm the emails AWS sends: the SES sender verification and the Budgets subscription.
6. Email (SES). New accounts are in the SES sandbox: mail only goes to verified addresses. Either verify each demo donor address (SES console → Identities → Create identity → Email address, then click the link) and list them in `SES_SANDBOX_RECIPIENTS` so the Lambdas may send to them, or request production access (SES console → Account dashboard → Request production access). Lambdas may send only from `SES_SENDER_EMAIL`.
7. Bedrock: in the Bedrock console (region `BEDROCK_REGION`) → Model access, enable the model behind `BEDROCK_MODEL_ID`.
8. Copy the stack outputs into `.env` for local dev (`ApiUrl` → `VITE_API_URL`, `UserPoolId` → `VITE_COGNITO_USER_POOL_ID`, `UserPoolClientId` → `VITE_COGNITO_CLIENT_ID`, `CdnUrl` → `VITE_CDN_URL`).
9. Frontend hosting: the stack creates the Amplify app with the `VITE_*` variables, the security headers and the build spec (`amplify.yml` at the repo root, which installs from the root and builds `shared` and `frontend`). Connect the GitHub repo in the Amplify console, then set `FRONTEND_ORIGIN` to the Amplify URL and deploy again so CORS allows it.
10. Demo data and NGO staff: `STAGE=dev ./scripts/seed-demo.sh seed` writes three sample NGOs and twelve sample wishes in every status (two waiting for review, two in Hindi), with drawn sample pictures (no real children or letters). An NGO staff member signs up in the app, then `STAGE=dev ./scripts/seed-demo.sh link <their email> demo-ngo-1` sets `custom:ngoId`, adds them to `ngo` and removes them from `donor`. They sign in again to get the new token, and can set the NGO's name, city and address on the profile page.
11. Smoke test: `curl <ApiUrl>health`.

Notes:

- The letters bucket and its S3 access-log bucket are `RETAIN` (children's data and its audit trail); other resources are `DESTROY` so `cdk destroy` cleans up. All three tables have point-in-time recovery.
- Lambda concurrency: the API Lambdas are bounded by the API throttling above. `PIPELINE_RESERVED_CONCURRENCY` caps the pipeline, but AWS keeps at least 100 unreserved, so new accounts with a total limit of 10 can't reserve any. Leave it empty there.

### Account limits in the new AWS experience

An account created through [Sign up for AWS (new)](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html) is preconfigured, and three of its limits change this stack. Check them before the first deploy.

- **One region, and you do not choose it.** AWS assigns the region from the contact country: India maps to Asia Pacific (Sydney) `ap-southeast-2`. Changing the contact address does not move it, and `ap-south-1` is refused. Set `WISH_TREE_REGION` to the project's region, or activate advanced features. See [AWS Regions for your projects](https://docs.aws.amazon.com/accounts/latest/reference/project-regions.html).
- **No cross-region features.** A Bedrock `in.`, `apac.` or `global.` inference profile is one, so use a plain model id in the project region. The code supports both.
- **Textract needs the Paid Plan.** The pipeline therefore reads handwriting with Bedrock vision alone, which it needs anyway for Hindi, and the stack grants no Textract action.
- **CloudFront needs account verification.** A new account gets `Your account must be verified before you can add new CloudFront resources` from CloudFormation. Open an AWS Support case (Account and billing, Account Activation, Account Verification). Until AWS answers, set `CDN_MODE=api`. The stack then serves redacted images through a small public API Gateway (`ImageApi`, stage `img`) that reads only `wishes/*` and `thank-you/*` from the redacted bucket. It has no edge cache. Switch back with `CDN_MODE=cloudfront` after verification, then re-seed or migrate stored `redactedImageUrl` values, because they hold the old host. Tracked in issue #28.

### The live dev stage

- **Web app:** https://wish-tree.upayan.dev (Amplify app `d2odpkg7ro7n0k`, branch `main`). DNS is in Cloudflare: the `wish-tree` CNAME to Amplify, one certificate CNAME, and three SES DKIM CNAMEs.
- **Email:** SES sends from `noreply@wish-tree.upayan.dev` (domain identity `SES_SENDER_DOMAIN`). The account is in the SES sandbox, so every recipient must be a verified address listed in `SES_SANDBOX_RECIPIENTS`.
- **Config:** `/wish-tree/dev/config` in SSM Parameter Store holds the deploy settings that CI uses. Update it with `aws ssm put-parameter --overwrite` when `.env` changes.
- **CI roles (not in the stack):** an IAM OIDC provider for GitHub and the roles `wish-tree-github-infra-deploy` and `wish-tree-github-deploy`. Their trust policy uses the repo's immutable subject `repo:Cheetos-gif@182199486/wish-tree@1500922246:ref:refs/heads/main`. Recreate them if the repo is renamed or moved.
- **NGO staff:** after an NGO user signs up, run `STAGE=dev ./scripts/seed-demo.sh link <email> <ngoId>`.

## Security review

`synth:check` runs cdk-nag. Findings we fixed: least-privilege IAM with explicit actions (no `grant*` wildcards), SES scoped to the sender identity, Bedrock scoped to one model (or one inference profile and its model), PITR on all tables, S3 access logs for both buckets, API access logs, optional TOTP MFA, latest Node runtime. Findings we accepted, with the reason in `acceptNagFindings()` in the stack:

| Rule            | Why it is accepted                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| IAM4 (Lambda)   | `AWSLambdaBasicExecutionRole` only writes CloudWatch Logs                                                            |
| IAM4 (API)      | API Gateway's account role for access logs, the documented managed policy                                            |
| IAM5            | `letters/*`, `thank-you/*`, redacted `*` prefixes; Rekognition needs `*`; an inference profile's model in any region |
| COG2            | MFA is optional so demo donors can sign up; NGO staff should turn it on                                              |
| COG8            | Cognito Plus is billed per user, over the $10 budget                                                                 |
| APIG2           | Request validators are in the OpenAPI definition, which cdk-nag can't see                                            |
| APIG3, CFR2     | WAF costs more than the budget; throttling limits abuse instead                                                      |
| APIG6           | Execution logs can hold request bodies and can't get a retention; access logs are on                                 |
| CFR1            | No country restriction needed for redacted images                                                                    |
| CFR3            | CloudFront standard logs need an ACL bucket; the origin bucket has S3 access logs                                    |
| CFR4            | The default `cloudfront.net` certificate can't set a minimum TLS; needs a custom domain                              |
| S1 (log bucket) | The access-log bucket doesn't log itself                                                                             |

The IAM policies were not validated with IAM Access Analyzer (no AWS account access while building this), so review them before the first deploy. Uploads are capped at 10 MB by the presigned POST policy. The browser strips EXIF and resizes photos, but only the web app does this: the presigned POST still accepts any JPEG or PNG up to 10 MB from anyone holding a form. If a second client ever uploads, bring back a server-side check (issue #21).
