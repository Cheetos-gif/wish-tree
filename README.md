# Wish Tree

Built for **Winter Hacks** (WeMakeDevs x AWS Builder Center).

NGO staff upload photos of kids' handwritten Christmas wishes. An AWS pipeline reads the handwriting (Textract), extracts the wish, age and a gift idea and hides names (Bedrock), and blurs faces (Rekognition). NGO staff review and approve each wish. Donors browse a public wish board, claim a wish and send the gift to the NGO. The NGO marks the wish delivered and uploads a thank-you note, and the donor gets an email (SES).

> Status: **bootstrap only.** Every feature is a stub marked `TODO`. No business logic yet.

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

 React app (Amplify) ──▶ API Gateway (REST, Cognito authorizer) ──▶ Lambda handlers ──▶ DynamoDB
        │                                                                 └──▶ SES (donor email on delivery)
        └── Cognito user pool (groups: ngo, donor)
```

Wish lifecycle (`WishStatus`): `PendingReview` → `Open` → `Claimed` → `GiftReceived` → `Delivered`.

| Concern     | Service                                                                             |
| ----------- | ----------------------------------------------------------------------------------- |
| Hosting     | Amplify                                                                             |
| API         | API Gateway REST + Lambda (Node 22, TypeScript, bundled by esbuild via CDK)         |
| Auth        | Cognito user pool, groups `ngo` and `donor`                                         |
| Data        | DynamoDB `Wishes` (GSI `status-city-index`), `NGOs`, `Donors`                       |
| Storage     | Private S3 bucket (originals, `letters/` prefix); redacted bucket behind CloudFront |
| AI pipeline | Textract, Bedrock, Rekognition                                                      |
| Email       | SES                                                                                 |
| Cost guard  | AWS Budget, $10/month, emails at 50% / 80% actual and 100% forecast                 |

Region: `ap-south-1`. Everything is one CDK stack: `infra/lib/wish-tree-stack.ts`.

API routes (all return `501` for now except `/health`):

| Method | Path                       | Auth  | Handler        |
| ------ | -------------------------- | ----- | -------------- |
| GET    | `/health`                  | none  | `health`       |
| POST   | `/upload-url`              | ngo   | `uploadUrl`    |
| GET    | `/wishes`                  | none  | `listWishes`   |
| GET    | `/wishes/{wishId}`         | none  | `getWish`      |
| POST   | `/wishes/{wishId}/claim`   | donor | `claimWish`    |
| PUT    | `/wishes/{wishId}/review`  | ngo   | `reviewWish`   |
| POST   | `/wishes/{wishId}/approve` | ngo   | `approveWish`  |
| PATCH  | `/wishes/{wishId}/status`  | ngo   | `updateStatus` |

API Gateway only checks that the caller is signed in. Enforcing the `ngo` / `donor` group (`cognito:groups` claim) is a TODO inside each handler.

## Folders

| Folder                                                   | What's in it                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `shared/`                                                | `@wish-tree/shared`: `Wish`, `NGO`, `Donor`, `WishStatus` (imported as TS source, no build step) |
| `frontend/`                                              | React + Vite + TS + Tailwind + React Router; 9 placeholder pages in `src/pages`                  |
| `backend/`                                               | Lambda handlers in `src/handlers`, helpers in `src/lib`                                          |
| `infra/`                                                 | AWS CDK app (`bin/`) and the single stack (`lib/`)                                               |
| `eslint.config.mjs`, `.prettierrc`, `tsconfig.base.json` | shared tooling config                                                                            |

## Local setup

Prereqs: Node 20+ (`.nvmrc`), npm 10+, Git. For deploying: AWS CLI with a configured profile.

```bash
git clone https://github.com/Cheetos-gif/wish-tree.git
cd wish-tree
npm install
cp .env.example .env        # fill in values; never commit .env
npm run dev                 # frontend at http://localhost:5173
```

The frontend runs without any AWS resources (pages are placeholders). `VITE_*` values in `.env` are only needed once you call the deployed API.

Checks: `npm run build` (type-checks every workspace, builds the frontend), `npm run lint` (ESLint + Prettier check), `npm run format` (Prettier write).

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

Notes: the letters bucket is `RETAIN` (it holds children's data); other resources are `DESTROY` so `cdk destroy` cleans up. Create Cognito users in the `ngo` / `donor` groups from the console until sign-up logic exists.
