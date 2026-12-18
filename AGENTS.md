# AGENTS.md

Instructions for AI coding agents working in this repository. Humans: read `README.md` first.

## What this repository is

Wish Tree is a pnpm workspace monorepo on AWS. NGO staff upload photos of children's wish letters. A pipeline reads and redacts them. NGO staff approve each wish. Donors claim wishes and send gifts to the NGO, never to the child.

Workspaces: `shared`, `frontend`, `backend` (Go, plus one Node file), `infra` (CDK).

## Golden rules

1. **`openapi/openapi.yaml` is the single source of truth for the API.** Never edit a generated file by hand. Edit the spec, then run `pnpm gen:api` and commit both generated files.
2. **Nothing private about a child may leave the API.** Responses are built field by field in `backend/internal/wish/view.go`. Do not add a field there without checking who may see it. Never log a name, a letter text, an address or an email. See `backend/internal/logging`.
3. **Never deploy from an agent session.** Do not run `cdk deploy`, `pnpm run deploy`, or any AWS write command. Offline synth is the limit.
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

- The AI pipeline (`backend/src/handlers/pipeline.ts`) is a stub. Its contract is in the file header and in issue #2. Nothing else is missing for an end-to-end run.
- Nothing has been deployed yet, so the Amplify build and the Cognito sign-in are unverified.
- `scripts/seed-demo.sh` fills a deployed stack with sample data, so the app works while the pipeline is a stub. The pipeline must skip upload ids that start with `demo-`.
- Open issues carry a severity label from `P0-blocker` to `P3-low` and one `area:` label.
