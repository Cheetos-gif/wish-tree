# The offline local stack

> **In short:** `make up` runs the whole app on your machine with Docker. It needs no AWS account and no paid API. It has five sample accounts and sample wishes, but no AI step.
>
> **Next:** [testing and CI](testing-and-ci.md) · [conventions](conventions.md)

[Back to the docs index](../README.md) · [Getting started](getting-started.md)

The whole app runs on your machine with Docker: the web app, the Go API and local stand-ins for DynamoDB (DynamoDB Local), S3 (SeaweedFS), SQS (ElasticMQ) and email (Mailpit). It needs no AWS account, credentials or paid API, and it never reads the root `.env`.

## What you need

To run the stack you only need Docker Desktop (Windows, macOS) or Docker Engine (Linux) with Linux containers and Docker Compose 2.24.0 or newer. GNU Make is optional: every `make` target is one `docker compose` command. On Windows, run them in PowerShell or Command Prompt; WSL and Git Bash are not needed. The images are published for x86-64 and ARM64 (Apple silicon, Windows on ARM, Linux ARM64).

## Start it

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

## Signing in

The sign-in page lists five sample accounts instead of a password form: two donors (`donor@local.test`, `donor2@local.test`) and staff of the three sample NGOs (`ngo1@local.test` to `ngo3@local.test`). Pick one and sign in. A banner on every page, in English and Hindi, says this is the local test version. Sign-up, email confirmation, password reset and MFA are Cognito features and exist only in a deployed stack.

## The AI step does not run locally

Reading letters and writing the wish card (Bedrock) and finding faces (Rekognition) need AWS. An NGO upload goes through the real presigned form (same type, size and key checks) into the local private bucket, and the upload page says no wish will be made from it. The sample wishes already have their redacted pictures. Marking a wish delivered with a new thank-you photo answers "note not ready", because no redacted copy is made; the sample Delivered wish shows its existing thank-you picture.

## Commands

The commands are the same on Linux, macOS and Windows.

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

## Good to know

- **Your data stays.** Claims, NGO edits, sign-ins, uploads and emails live in Docker volumes and survive `make down`, restarts and `make up`. Starting again only adds sample data that is missing; it never overwrites a change or brings back a letter an NGO turned down. Only `make reset CONFIRM=wish-tree-local` deletes it.
- **Hot reload.** Edits in `frontend/src` and `shared/src` reload the page; edits to Go files or `openapi/openapi.yaml` rebuild and restart the API (Air). Both watch by polling, so they work through Docker Desktop's file sharing. Changes to `package.json`, the lockfile, `go.mod` or the Vite config need `make up` to rebuild the images.
- **Docker Desktop file sharing.** The checkout must be in a folder Docker Desktop shares (by default your home folder on macOS and any drive on Windows with the WSL 2 backend).
- **Ports.** Everything listens on 127.0.0.1 only. If a port is taken, choose another for that command: `make up LOCAL_WEB_PORT=5174` (also `LOCAL_API_PORT`, `LOCAL_S3_PORT`, `LOCAL_MAIL_PORT`). With plain Compose, set the same variables in the environment. Keep using the same web and S3 ports afterwards: the stored sample picture links and sign-ins belong to the address they were made for, and the API refuses to start on a different one until you `make reset`.
- **Service worker.** Off by default, so it never holds on to old files while you work. `make up LOCAL_SERVICE_WORKER=1` (or `LOCAL_SERVICE_WORKER=1 pnpm dev:frontend`) registers it on localhost; in the dev server it caches nothing. Push stays off locally: the local API has no VAPID key. To try offline use, build the app and run `pnpm --filter @wish-tree/frontend preview`.

## Editing and native tests

For editing and native tests you also need the tools in [native tools](testing-and-ci.md#native-tools). `make gen` (`pnpm gen:api`) needs Node, pnpm and Go. `make smoke` (`pnpm test:local`) needs Node, pnpm and Playwright Chromium (`pnpm --filter @wish-tree/frontend exec playwright install chromium`); it starts a separate Compose project, `wish-tree-smoke`, on ports 15173, 18080, 18333 and 18025, tests sign-in, claims, emails, the NGO review, uploads and restarts in a browser, and deletes only that project's containers and volumes at the end.

**Next:** [testing and CI](testing-and-ci.md)
