# AGENTS.md

Instructions for AI coding agents working in this repository. Humans: read `README.md` first.

## What this repository is

Wish Tree is a pnpm workspace monorepo on AWS. NGO staff upload photos of children's wish letters. A pipeline reads and redacts them. NGO staff approve each wish. Donors claim wishes and send gifts to the NGO, never to the child.

Workspaces: `shared`, `frontend`, `backend` (Go, plus one Node file), `infra` (CDK).

## Golden rules

1. **`openapi/openapi.yaml` is the single source of truth for the API.** Never edit a generated file by hand. Edit the spec, then run `pnpm gen:api` and commit both generated files.
2. **Nothing private about a child may leave the API.** Responses are built field by field in `backend/internal/wish/view.go`. Do not add a field there without checking who may see it. Never log a name, a letter text, an address or an email. See `backend/internal/logging`.
3. **Agents run the AWS commands themselves.** The owner does not type them. An agent may run the AWS CLI, `cdk bootstrap`, `cdk diff` and `cdk deploy`, `pnpm run deploy`, `scripts/seed-demo.sh`, and the Cloudflare DNS changes for the project domain. Use the profile in `.env` (`AWS_PROFILE`) and the stack region. Rules:
   - Run `cdk diff` and `pnpm --filter @wish-tree/infra synth:check` before every deploy. Read the IAM changes.
   - A dev deploy needs no extra approval.
   - A prod deploy, a delete (`cdk destroy`, bucket or table removal, DNS record removal), and any spend-limit or plan change need an explicit yes from the owner in the current session.
   - Never print or commit credentials. Never create access keys. Sign in with `aws login`.
   - Stay inside the project account and region. Never run a command against another account.
   - Merging to `main` deploys the dev stack and the web app by itself (`.github/workflows/deploy.yml`), after the `check` workflow passes on that commit. Do not deploy by hand for a normal change. Open a pull request.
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

`pnpm check` runs build, lint, tests, the Node tooling tests, the Go race tests and the generated-types check. CI runs the same, plus the offline synth. CI has no AWS credentials.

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
- **Branches:** one branch per change, pull request into `main`. No direct pushes to `main`.
- **Go:** standard library style. Small interfaces defined where they are used. Context first. Wrapped errors. No package-level AWS clients, so handlers stay testable. Tests are table-driven and run with `-race`.
- **TypeScript:** strict mode. No `any`. No `dangerouslySetInnerHTML`.
- **React:** one responsibility per component. Data through the typed API client in `frontend/src/api`. Routes are code-split and guarded by Cognito group.
- **Accessibility:** every page has an axe test. Keep labels, focus order and 44px touch targets.
- **Strings:** every user-visible string lives in `frontend/src/i18n/en.ts` and `hi.ts`. A missing Hindi key fails the build.
- **Formatting:** `pnpm format`. Never hand-format.

## Adding an API route

1. Add the route to `openapi/openapi.yaml`, with its `operationId`.
2. `pnpm gen:api`.
3. Add `backend/cmd/<operationId>/main.go`.
4. Add the function to `apiFunctions` in `infra/lib/wish-tree-stack.ts`. Synth fails when the spec and the stack disagree.
5. Grant only the actions the handler calls, on the resources it uses.
6. Add handler tests, then run `pnpm check` and `pnpm --filter @wish-tree/infra synth:check`.

## Known state

- The AI pipeline is implemented in `backend/src/handlers/pipeline/` (owner: @RK-NerdyBirdy). It must skip upload ids that start with `demo-`. It reads handwriting with Bedrock vision. Textract is not used.
- Deployed: the `dev` stage, in account 936274645053, region `ap-southeast-2`. Web app: https://wish-tree.upayan.dev. There is no `prod` stage yet. The README section "The live dev stage" lists the pieces that live outside the stack (DNS, OIDC roles, SSM config).
- CloudFront is blocked until AWS verifies the account (issue #28). Keep `CDN_MODE=api` in the SSM config until then.
- A merge to `main` deploys by itself. CI is `check` (build, lint, tests, Go race tests, synth, three-OS matrix, Compose smoke test, workflow lint) on every pull request and on `main`. Branch protection needs a repo admin. Until it is on, never push to `main` directly.
- `scripts/seed-demo.sh` fills a deployed stack with sample data. Use it for demos and NGO staff linking.
- Open issues carry a severity label from `P0-blocker` to `P3-low` and one `area:` label.
