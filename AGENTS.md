# AGENTS.md

Instructions for AI coding agents working in this repository. Humans: read `README.md` first. The detail lives in [`docs/`](docs/README.md); this file keeps only the rules.

Wish Tree is a pnpm workspace monorepo on AWS: `shared`, `frontend`, `backend` (Go, plus the Node AI pipeline), `infra` (CDK). NGO staff upload photos of children's wish letters. A pipeline reads and redacts them. NGO staff approve each wish. Donors claim wishes and send gifts to the NGO, never to the child. [Architecture overview](docs/architecture/overview.md).

## Golden rules

1. **`openapi/openapi.yaml` is the single source of truth for the API.** Never edit a generated file by hand. Edit the spec, then run `pnpm gen:api` and commit both generated files.
2. **Nothing private about a child may leave the API.** Responses are built field by field in `backend/internal/wish/view.go`. Do not add a field there without checking who may see it. Never log a name, a letter text, an address or an email. See `backend/internal/logging` and [data and privacy](docs/architecture/data-and-privacy.md).
3. **Agents run the AWS commands themselves.** The owner does not type them. An agent may run the AWS CLI, `cdk bootstrap`, `cdk diff` and `cdk deploy`, `pnpm run deploy`, `scripts/seed-demo.sh`, and the Cloudflare DNS changes for the project domain. Use the profile in `.env` (`AWS_PROFILE`) and the stack region. Rules:
   - Run `cdk diff` and `pnpm --filter @wish-tree/infra synth:check` before every deploy. Read the IAM changes.
   - A dev deploy needs no extra approval.
   - A prod deploy, a delete (`cdk destroy`, bucket or table removal, DNS record removal), and any spend-limit or plan change need an explicit yes from the owner in the current session.
   - Never print or commit credentials. Never create access keys. Sign in with `aws login`.
   - Stay inside the project account and region. Never run a command against another account.
   - Merging to `main` deploys the dev stack and the web app by itself (`.github/workflows/deploy.yml`), after the checks for the changed parts pass on that commit. Do not deploy by hand for a normal change. Open a pull request. See [deploy](docs/operations/deploy.md).
4. **Never commit a secret.** `.env` is ignored. Use `.env.example` for new settings.
5. **Never force-push a shared branch.**

## Checks

Run these after your last edit. Do not run them between edits.

| Change                      | Command                                         |
| --------------------------- | ----------------------------------------------- |
| Any TypeScript or Go change | `pnpm check` (or `make check` in the container) |
| Infra change                | `pnpm --filter @wish-tree/infra synth:check`    |
| Spec change                 | `pnpm gen:api` then `pnpm check`                |
| Frontend only               | `pnpm --filter @wish-tree/frontend test`        |
| Backend only                | `pnpm test:go`                                  |
| Docs only                   | `pnpm exec prettier --check .`                  |

`pnpm check` runs build, lint, tests, the Node tooling tests, the Go race tests and the generated-types check. CI runs the same, plus the offline synth, split into `ci-*.yml` workflows that run only for the areas a pull request changes. CI has no AWS credentials. [Testing and CI](docs/development/testing-and-ci.md).

## Ownership

`.github/CODEOWNERS` is the source of truth. Summary:

| Area              | Paths                                                               | Owner                        |
| ----------------- | ------------------------------------------------------------------- | ---------------------------- |
| Frontend          | `frontend/`, `amplify.yml`                                          | @Cheetos-gif                 |
| Backend and infra | `backend/`, `infra/`, `openapi/`, `scripts/`, `shared/`, `.github/` | @upayanmazumder, @swayam5342 |
| AI pipeline       | `backend/src/handlers/`                                             | @RK-NerdyBirdy               |

Stay inside the area you were asked to change. Touching another owner's paths adds a required reviewer.

## Conventions

- **Commits:** conventional style, past tense subject, for example `feat(backend): added the claim handler`.
- **Branches:** one branch per change, pull request into `main`. No direct pushes to `main`. Branch protection needs a repo admin; until it is on, never push to `main` directly.
- **Go:** standard library style. Small interfaces defined where they are used. Context first. Wrapped errors. No package-level AWS clients, so handlers stay testable. Tests are table-driven and run with `-race`.
- **TypeScript:** strict mode. No `any`. No `dangerouslySetInnerHTML`.
- **React:** one responsibility per component. Data through the typed API client in `frontend/src/api`. Routes are code-split and guarded by Cognito group.
- **Accessibility:** every page has an axe test. Keep labels, focus order and 44px touch targets.
- **Strings:** every user-visible string lives in `frontend/src/i18n/en.ts` and `hi.ts`. A missing Hindi key fails the build, and a test fails if a Hindi string drops or renames a `{{placeholder}}` or is empty.
- **Formatting:** `pnpm format`. Never hand-format.
- **Diagrams:** no ASCII diagrams. Use Mermaid code blocks for flows, sequences and lifecycles, and SVG files in `docs/assets/` for the architecture and anything in the README.
- **New API route:** add the route with its `operationId` to `openapi/openapi.yaml`, then `pnpm gen:api`, then `backend/cmd/<operationId>/main.go`, then `apiFunctions` in `infra/lib/wish-tree-stack.ts`. Grant only the actions the handler calls, on the resources it uses. Add handler tests, then run `pnpm check` and `synth:check`. [All six steps](docs/development/conventions.md#adding-an-api-route).
- **Issues:** each carries a severity label from `P0-blocker` to `P3-low` and one `area:` label.

## Current state

- **AI pipeline:** implemented in `backend/src/handlers/pipeline/` (owner: @RK-NerdyBirdy). It must skip upload ids that start with `demo-`. It reads handwriting with Bedrock vision. Textract is not used. [The AI pipeline](docs/architecture/ai-pipeline.md).
- **Deployed:** the `dev` stage only, no `prod` yet. Account, region and the pieces outside the stack (DNS, OIDC roles, SSM config): [the live dev stage](docs/operations/live-dev-stage.md).
- **CloudFront** is blocked until AWS verifies the account (issue #28). Keep `CDN_MODE=api` in the SSM config until then. [AWS account limits](docs/operations/aws-account.md).
- **Demo data:** `scripts/seed-demo.sh` fills a deployed stack with sample data. Use it for demos and NGO staff linking. Never upload a real child's letter: letters are processed in Sydney, outside India, and India-only hosting is future work ([where letters are processed](docs/operations/security.md#where-letters-are-processed)).

## Docs map

[Product](docs/overview/product.md) · [Business](docs/overview/business.md) · [Architecture](docs/architecture/overview.md) · [Web app](docs/architecture/web-app.md) · [API](docs/architecture/api.md) · [Data and privacy](docs/architecture/data-and-privacy.md) · [AI pipeline](docs/architecture/ai-pipeline.md) · [Getting started](docs/development/getting-started.md) · [Local stack](docs/development/local-stack.md) · [Testing and CI](docs/development/testing-and-ci.md) · [Conventions](docs/development/conventions.md) · [Deploy](docs/operations/deploy.md) · [AWS account](docs/operations/aws-account.md) · [Live dev stage](docs/operations/live-dev-stage.md) · [Security](docs/operations/security.md)
