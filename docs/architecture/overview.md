# Architecture overview

> **In short:** a React web app talks to an API on AWS. The API is built from one OpenAPI file and runs as small Go functions. A separate AI function reads each uploaded letter. Everything is one CDK stack per stage.
>
> **Next:** [the web app](web-app.md) · [the API](api.md) · [data and privacy](data-and-privacy.md) · [the AI pipeline](ai-pipeline.md)

[Back to the docs index](../README.md)

## The parts in plain words

- **Web app.** The website that people use. React, hosted on AWS Amplify.
- **API.** The set of addresses the web app calls to read and change data. Amazon API Gateway receives each call, checks it, and passes it to a small Go program (an AWS Lambda function). There is one function per route.
- **Sign-in.** Amazon Cognito keeps the user accounts and the two groups, `ngo` and `donor`.
- **Database.** Amazon DynamoDB keeps the wishes, the NGOs and the donors.
- **File storage.** Amazon S3 keeps the photos: one private bucket for originals and one bucket for redacted copies.
- **AI pipeline.** A Node.js Lambda function. It runs when a photo lands in the private bucket. It uses Amazon Bedrock to read the letter and Amazon Rekognition to find faces.
- **Email.** Amazon SES sends the claim and delivery emails. Amazon SQS queues the emails that go out when an NGO saves a new drop-off address.

## The diagram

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

The same picture as a Mermaid diagram:

```mermaid
flowchart LR
    staff([NGO staff]) -->|upload photo| letters[(S3: private letters)]
    letters -->|new photo| pipeline[AI pipeline Lambda]
    pipeline -->|read and redact| bedrock[Bedrock]
    pipeline -->|find faces| rekognition[Rekognition]
    pipeline -->|redacted copy| redacted[(S3: redacted images)]
    pipeline -->|wish in PendingReview| db[(DynamoDB)]
    redacted --> cdn[CloudFront or image API]
    web[React web app on Amplify] --> api[API Gateway from openapi.yaml]
    web --> cognito[Cognito: groups ngo and donor]
    api --> go[Go Lambdas, one per route]
    go --> db
    go --> ses[SES email]
    cdn --> web
```

`openapi/openapi.yaml` is the single source of truth for the API. API Gateway is built from it (`SpecRestApi`), and the Go and TypeScript types are generated from it.

Wish lifecycle (`WishStatus`): `PendingReview` → `Open` → `Claimed` → `GiftReceived` → `Delivered`, or `PendingReview` → `Rejected` when the NGO turns a letter down. [The product](../overview/product.md#how-a-wish-moves) shows it as a picture.

## Services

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

Everything is one CDK stack per stage, `WishTree-<stage>` (`infra/lib/wish-tree-stack.ts`). The region defaults to `ap-south-1` and every fixed name has the stage in it (`wish-tree-dev-wishes`), so `dev` and `prod` can share an account. The live dev stage runs in `ap-southeast-2`. [Deploy](../operations/deploy.md) lists the settings.

## Folders

| Folder                                                   | What's in it                                                                                                   |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `shared/`                                                | `@wish-tree/shared`: `Wish`, `NGO`, `Donor`, `WishStatus`, API types in `src/api` (generated)                  |
| `frontend/`                                              | React web app ([the web app](web-app.md)); tests in `src/test`, Compose end-to-end test in `e2e/`              |
| `openapi/`                                               | `openapi.yaml`, the API contract                                                                               |
| `backend/`                                               | Go module: `cmd/<handler>` per Lambda, `internal/` packages; `src/handlers/pipeline.ts` and `pipeline/` (Node) |
| `scripts/`                                               | `gen-api.mjs`, `check-go.mjs`, `local*.mjs` (Node), `seed-demo.sh` (AWS demo data, Bash)                       |
| `infra/`                                                 | AWS CDK app (`bin/`), the stack, settings and security headers (`lib/`)                                        |
| `amplify.yml`                                            | Amplify Hosting build for the monorepo                                                                         |
| `Dockerfile`, `compose.yaml`, `Makefile`, `docker/local` | The offline development stack ([the offline local stack](../development/local-stack.md))                       |
| `eslint.config.mjs`, `.prettierrc`, `tsconfig.base.json` | shared tooling config                                                                                          |
| `.github/`                                               | `CODEOWNERS` (who reviews what), the `check.yml` workflow and the `deploy.yml` workflow                        |
| `docs/`                                                  | This documentation and its SVG art (`docs/assets/`)                                                            |
| `AGENTS.md`                                              | Rules for AI coding agents: golden rules, checks, conventions                                                  |

**Next:** [the web app](web-app.md) · [the API](api.md)
