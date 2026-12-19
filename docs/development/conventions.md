# Conventions

> **In short:** one branch and one pull request per change. Conventional commit subjects in the past tense. Every visible string in English and Hindi. Every page passes an accessibility test. The OpenAPI file comes first for any API change.
>
> **Next:** [testing and CI](testing-and-ci.md) · [the API](../architecture/api.md)

[Back to the docs index](../README.md) · [Getting started](getting-started.md)

## Who owns what

`.github/CODEOWNERS` is the source of truth. GitHub asks the owner of a path to review every pull request that touches it.

| Area              | Paths                                                               | Owner                        |
| ----------------- | ------------------------------------------------------------------- | ---------------------------- |
| Frontend          | `frontend/`, `amplify.yml`                                          | @Cheetos-gif                 |
| Backend and infra | `backend/`, `infra/`, `openapi/`, `scripts/`, `shared/`, `.github/` | @upayanmazumder, @swayam5342 |
| AI pipeline       | `backend/src/handlers/`                                             | @RK-NerdyBirdy               |

`openapi/openapi.yaml` and `shared/src/status.ts` change both sides, so the frontend and the backend owners both review them.

Work in your own area. A change outside it adds a required reviewer, which is fine when the change needs it.

Issues carry a severity label (`P0-blocker` to `P3-low`) and one `area:` label, so you can filter the list to your own work. AI coding agents: read [`AGENTS.md`](../../AGENTS.md).

## Code style

- **Commits:** conventional style, past tense subject, for example `feat(backend): added the claim handler`.
- **Branches:** one branch per change, pull request into `main`. No direct pushes to `main`.
- **Go:** standard library style. Small interfaces defined where they are used. Context first. Wrapped errors. No package-level AWS clients, so handlers stay testable. Tests are table-driven and run with `-race`.
- **TypeScript:** strict mode. No `any`. No `dangerouslySetInnerHTML`.
- **React:** one responsibility per component. Data through the typed API client in `frontend/src/api`. Routes are code-split and guarded by Cognito group.
- **Accessibility:** every page has an axe test. Keep labels, focus order and 44px touch targets.
- **Strings:** every user-visible string lives in `frontend/src/i18n/en.ts` and `hi.ts`. A missing Hindi key fails the build, and `src/i18n/parity.test.ts` fails if the two languages have different keys, a Hindi string drops or renames a `{{placeholder}}`, or any text is empty.
- **Formatting:** `pnpm format`. Never hand-format.
- **Diagrams:** no ASCII diagrams. Use Mermaid code blocks for flows, sequences and lifecycles, and SVG files in `docs/assets/` for the architecture and anything in the README. The SVG files use the web app's colours and fonts, with no scripts and no external links.

## Adding an API route

`openapi/openapi.yaml` is the single source of truth. Never edit a generated file by hand.

The short version:

1. Add the route to `openapi/openapi.yaml`, with its `operationId`.
2. `pnpm gen:api`.
3. Add `backend/cmd/<operationId>/main.go`.
4. Add the function to `apiFunctions` in `infra/lib/wish-tree-stack.ts`. Synth fails when the spec and the stack disagree.
5. Grant only the actions the handler calls, on the resources it uses.
6. Add handler tests, then run `pnpm check` and `pnpm --filter @wish-tree/infra synth:check`.

The detail:

1. Edit `openapi/openapi.yaml`. Keep to OpenAPI 3.0 features (API Gateway imports 3.0; CDK relabels the file and adds the AWS integrations in `infra/lib/api-definition.ts`).
2. `pnpm gen:api` regenerates `backend/internal/api/api.gen.go` (oapi-codegen, types only) and `shared/src/api/openapi.gen.ts` (openapi-typescript). Commit both.
3. A new route needs a handler in `backend/cmd/<operationId>/main.go` and an entry in `apiFunctions` in the stack; synth fails if the two don't match.
4. `WishStatus` in `shared/src/status.ts` must keep the same values as the spec enum; the shared build fails otherwise.

**Next:** [testing and CI](testing-and-ci.md)
