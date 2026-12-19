# Testing and CI

> **In short:** run `pnpm check` (or `make check` in Docker) before you open a pull request. CI runs the same checks on Linux, macOS and Windows, plus an end-to-end test of the offline stack. A merge to `main` deploys only after `check` passes.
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
- `pnpm --filter @wish-tree/infra synth:check`: synthesizes a `dev` and a `prod` stack with placeholder settings, no AWS account needed. Builds the Go binaries, runs cdk-nag (AwsSolutions) and fails on any unacknowledged finding or on a resource name the two stages would share.
- `pnpm check`: build, lint, tests, tooling tests, Go checks and the generated-types check together.

Which check to run for which change:

| Change                      | Command                                         |
| --------------------------- | ----------------------------------------------- |
| Any TypeScript or Go change | `pnpm check` (or `make check` in the container) |
| Infra change                | `pnpm --filter @wish-tree/infra synth:check`    |
| Spec change                 | `pnpm gen:api` then `pnpm check`                |
| Frontend only               | `pnpm --filter @wish-tree/frontend test`        |
| Backend only                | `pnpm test:go`                                  |
| Docs only                   | `pnpm exec prettier --check .`                  |

## CI workflows

CI (`.github/workflows/check.yml`) runs on every pull request with Node from `.nvmrc` and Go 1.26.4, and has no AWS credentials. On Linux it runs `pnpm check` (Go tests with `-race`) and `synth:check`. On Linux, macOS and Windows it runs the tooling tests, the TypeScript build, the generated-type check and `go test ./...`. A separate Linux job runs `pnpm test:local` against an isolated Compose project.

| Workflow                | When it runs                                           | What it does                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check` (`check.yml`)   | Every pull request and every push to `main`            | Jobs: `check` (build, lint, tests, Go race tests, offline synth), `workflow lint` (actionlint), `native` on Ubuntu, macOS and Windows, and `offline stack smoke test (Compose)`. |
| `deploy` (`deploy.yml`) | After `check` passes on `main`, or by hand from GitHub | Deploys the dev stack, then the web app. [Deploy](../operations/deploy.md) has the detail.                                                                                       |

CI has no AWS credentials for `check`. Branch protection needs a repo admin. Until it is on, never push to `main` directly.

**Next:** [conventions](conventions.md)
