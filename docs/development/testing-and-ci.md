# Testing and CI

> **In short:** run `pnpm check` (or `make check` in Docker) before you open a pull request. CI splits the checks by area and runs only the ones that your change touches. A merge to `main` deploys each changed part after its checks pass again.
>
> **Next:** [conventions](conventions.md) · [deploy](../operations/deploy.md)

[Back to the docs index](../README.md) · [Getting started](getting-started.md)

## Native tools

You need these only to edit code and run the checks outside Docker. `make check` runs every check in a container with no extra tools.

Prereqs: Node 22.13+ (`.nvmrc` pins 22.24.0), pnpm 11.28.6 (`corepack enable` or `npm install -g pnpm@11.28.6`), Git, Go 1.26+ (backend) with a C compiler for the race tests. Optional: [golangci-lint](https://golangci-lint.run) v2.14.0. For deploying: AWS CLI with a configured profile. CDK builds the Go Lambdas with your local Go; without Go it falls back to Docker.

```bash
git clone https://github.com/Cheetos-gif/wish-tree.git
cd wish-tree
pnpm install --frozen-lockfile
```

## The checks

Checks (the root`pnpm-lock.yaml` is the only lockfile):

- `pnpm build`: type-checks every workspace, builds the frontend.
- `pnpm lint`: ESLint + Prettier check. `pnpm format` fixes formatting.
- `pnpm test`: the web app tests (Vitest, Testing Library, axe-core) and the infra settings tests. The photo tests (`*.browser.test.ts`) run in a real Chromium through Playwright: run `pnpm --filter @wish-tree/frontend exec playwright install chromium` once, or have Google Chrome installed.
- `pnpm test:tooling`: tests for the Node scripts in `scripts/`.
- `pnpm test:go`: `gofmt`, `go vet`, `golangci-lint` (if installed) and `go test -race ./...` for `backend/`. Without a C compiler it fails and points to `make check`.
- `pnpm check:generated`: fails if the generated API types are out of date with the spec. It generates into a temporary folder and never changes your checkout.
- `pnpm test:contrast`: runs axe's colour-contrast rule in a real Chromium on every page of the web app, in English and Hindi, in normal and error states (about 2.5 minutes). It needs no AWS or Docker: it starts the app itself with a fake sign-in and fake API answers. Run it after any change to the colours in `tailwind.config.js` or to a component's text colours. It is not part of `pnpm check`, because it needs a browser; use `--lang=en` or `--only=board` to run less.
- `pnpm test:lighthouse`: builds the web app, serves it on `127.0.0.1` with a fake API, and runs Lighthouse (mobile, slow network) in Chromium on the wish board, a wish and the sign-in page, three times each, and counts the run with the median performance score. It fails if a page scores below the thresholds at the top of `frontend/e2e/lighthouse.mjs` (performance, accessibility, best practices, SEO). Each page also prints its metrics, the elements that moved and the slowest scripts, so a drop shows where it came from. Lighthouse no longer has a PWA category: the install and offline checks are `src/pwa/pwa.browser.test.ts`, which asks Chromium itself whether the app can be installed, then reloads it with no network. Not part of `pnpm check`, because it needs a browser; use `--only=sign-in` to run one page.
- `pnpm --filter @wish-tree/infra synth:check`: synthesizes a `dev` and a `prod` stack with placeholder settings, no AWS account needed. Builds the Go binaries, runs cdk-nag (AwsSolutions) and fails on any unacknowledged finding or on a resource name the two stages would share.
- `pnpm check`: build, lint, tests, tooling tests, Go checks and the generated-types check together.

Which check to run for which change:

| Change                      | Command                                         |
| --------------------------- | ----------------------------------------------- |
| Any TypeScript or Go change | `pnpm check` (or `make check` in the container) |
| Infra change                | `pnpm --filter @wish-tree/infra synth:check`    |
| Spec change                 | `pnpm gen:api` then `pnpm check`                |
| Frontend only               | `pnpm --filter @wish-tree/frontend test`        |
| Colour or text style change | `pnpm test:contrast`                            |
| Page weight, fonts, startup | `pnpm test:lighthouse`                          |
| Backend only                | `pnpm test:go`                                  |
| Docs only                   | `pnpm exec prettier --check .`                  |

## CI workflows

CI runs on every pull request, with Node from `.nvmrc` and Go 1.26.4, and has no AWS credentials. It is split into one workflow per area (`.github/workflows/ci-*.yml`). Each workflow first asks which files the pull request changed (`.github/actions/changed`). It runs its jobs only when its own files changed, so a docs-only pull request runs little more than lint. When it cannot tell, it runs everything. Each workflow ends with a short **gate** job that always reports a result, so branch protection can require the gate names.

| Workflow                | Gate            | Runs when these change                                                              | What it does                                                                                                                                                           |
| ----------------------- | --------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci-lint`               | `lint`          | Always                                                                              | `pnpm lint`: ESLint and Prettier for the whole repo.                                                                                                                   |
| `ci-backend`            | `backend`       | `backend/`, `openapi/`, `shared/`, the Go and API scripts, root tooling             | Go format, vet, lint and race tests (`pnpm test:go`), the generated-types check, the AI pipeline build and tests.                                                      |
| `ci-frontend`           | `frontend`      | `frontend/`, `shared/`, `openapi/`, the bundle script, root tooling                 | Web app build, bundle check (`pnpm check:bundle`: no offline-only code, no `data:` image the site's CSP blocks), unit and browser tests. On pull requests, Lighthouse. |
| `ci-infra`              | `infra`         | `infra/`, `backend/`, `openapi/`, `amplify.yml`, the local table file, root tooling | CDK unit tests, offline synth with cdk-nag (`synth:check`).                                                                                                            |
| `ci-tooling`            | `tooling`       | `scripts/`, Go code, `shared/`, `openapi/`, root tooling                            | On Linux, macOS and Windows: tooling tests, TypeScript build, generated-types check, `go test`.                                                                        |
| `ci-local-stack`        | `local stack`   | The Docker files, `backend/`, `frontend/`, `shared/`, `openapi/`, the local scripts | `make doctor`, then `pnpm test:local` against an isolated Compose project.                                                                                             |
| `ci-workflows`          | `workflow lint` | `.github/`                                                                          | actionlint on the workflows and local actions.                                                                                                                         |
| `deploy` (`deploy.yml`) | none            | Every push to `main`, or by hand from GitHub                                        | Runs the checks for the changed parts again, then deploys them. [Deploy](../operations/deploy.md) has the detail.                                                      |

"Root tooling" means `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.nvmrc` and `tsconfig.base.json`. The exact file lists are in each workflow. A change to `.github/actions/` runs every workflow.

Branch protection needs a repo admin. Until it is on, never push to `main` directly.

**Next:** [conventions](conventions.md)
