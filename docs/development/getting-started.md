# Getting started

> **In short:** install Docker, clone the repo, run `make up`, and open http://localhost:5173. Sign in with one of five sample accounts. You need no AWS account.
>
> **Next:** [the offline local stack in detail](local-stack.md) · [testing and CI](testing-and-ci.md) · [conventions](conventions.md)

[Back to the docs index](../README.md)

## 1. Install Docker

Install Docker Desktop (Windows, macOS) or Docker Engine (Linux), with Docker Compose 2.24.0 or newer. GNU Make is optional. Nothing else is needed to run the app.

## 2. Start the app

```bash
git clone https://github.com/Cheetos-gif/wish-tree.git
cd wish-tree
make up
```

The first start needs the internet to download images. After that, it runs offline. Open http://localhost:5173 for the web app and http://localhost:8025 for the test email inbox.

## 3. Sign in

The sign-in page lists five sample accounts. Pick one:

| Account                                 | Role                           |
| --------------------------------------- | ------------------------------ |
| `donor@local.test`, `donor2@local.test` | Donors                         |
| `ngo1@local.test` to `ngo3@local.test`  | Staff of the three sample NGOs |

Try the full flow: claim a wish as a donor, then sign in as the NGO and mark the gift received and delivered. Every email appears in the test inbox.

## 4. Stop or reset

| Command                              | What it does                               |
| ------------------------------------ | ------------------------------------------ |
| `make down`                          | Stop. Your local data stays.               |
| `make logs`                          | Follow the logs.                           |
| `make check`                         | Run every repository check in a container. |
| `make reset CONFIRM=wish-tree-local` | Delete all local data and start again.     |

The AI step does not run locally, so an uploaded letter does not become a wish. The sample wishes cover every status.

## Next steps

- Every command, port and option: [the offline local stack](local-stack.md).
- Native tools, checks and CI: [testing and CI](testing-and-ci.md).
- How we write code, and how to add an API route: [conventions](conventions.md).
- How the parts fit together: [architecture overview](../architecture/overview.md).
- AI coding agents: read [`AGENTS.md`](../../AGENTS.md) first.
