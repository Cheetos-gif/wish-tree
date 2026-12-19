# Wish Tree documentation

> **In short:** start with the page for your role. Each page opens with a short summary and links to the next level of detail. Stop reading when you have what you need.

New to Wish Tree? Read the [project README](../README.md) first. It tells the story in five minutes.

## Who should read what

| You are                       | Start here                                        | Then, if you need more                                                                                                                         |
| ----------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A judge, partner or NGO       | [The product](overview/product.md)                | [The business view](overview/business.md)                                                                                                      |
| A developer, new to the code  | [Getting started](development/getting-started.md) | [Architecture overview](architecture/overview.md), [Conventions](development/conventions.md)                                                   |
| A frontend developer          | [The web app](architecture/web-app.md)            | [Conventions](development/conventions.md), [Testing and CI](development/testing-and-ci.md)                                                     |
| A backend or API developer    | [The API](architecture/api.md)                    | [Data and privacy](architecture/data-and-privacy.md), [`openapi/openapi.yaml`](../openapi/openapi.yaml)                                        |
| An AI pipeline developer      | [The AI pipeline](architecture/ai-pipeline.md)    | [Data and privacy](architecture/data-and-privacy.md)                                                                                           |
| Someone who deploys or audits | [Deploy](operations/deploy.md)                    | [AWS account limits](operations/aws-account.md), [The live dev stage](operations/live-dev-stage.md), [Security review](operations/security.md) |
| An AI coding agent            | [`AGENTS.md`](../AGENTS.md)                       | The pages that `AGENTS.md` links                                                                                                               |

## All pages

**Overview** (no code needed)

- [The product](overview/product.md): users, the user flow, the privacy rules.
- [The business view](overview/business.md): the problem, typical alternatives, model ideas, risks, metrics.

**Architecture** (how it is built)

- [Overview](architecture/overview.md): the diagram, the parts in plain words, the folders.
- [The web app](architecture/web-app.md): pages, sign-in, languages, accessibility, security.
- [The API](architecture/api.md): routes, rules, errors. The contract is [`openapi/openapi.yaml`](../openapi/openapi.yaml).
- [Data and privacy](architecture/data-and-privacy.md): what is stored, who sees what, redaction.
- [The AI pipeline](architecture/ai-pipeline.md): what it does and its limits.

**Development** (working on the code)

- [Getting started](development/getting-started.md): run everything with Docker in a few minutes.
- [The offline local stack](development/local-stack.md): every command and option.
- [Testing and CI](development/testing-and-ci.md): native tools, checks, the CI workflows.
- [Conventions](development/conventions.md): ownership, code style, languages, accessibility, adding an API route.

**Operations** (running it on AWS)

- [Deploy](operations/deploy.md): automatic deploys from `main`, the first manual deploy, settings.
- [AWS account limits](operations/aws-account.md): limits of a new AWS account, CloudFront and `CDN_MODE=api`, the SES sandbox.
- [The live dev stage](operations/live-dev-stage.md): the pieces outside the stack (DNS, CI roles, config).
- [Security review](operations/security.md): cdk-nag findings we fixed and the ones we accepted.

## Art

The pictures in [`assets/`](assets) are hand-made SVG files. They use the colours and fonts of the web app ([`frontend/tailwind.config.js`](../frontend/tailwind.config.js)). They have no scripts and no external links.
