# The live dev stage

> **In short:** the `dev` stage runs at https://wish-tree.upayan.dev, in region `ap-southeast-2`. A few pieces live outside the CDK stack: DNS in Cloudflare, the GitHub OIDC roles, and the deploy settings in SSM. There is no `prod` stage yet.
>
> **Next:** [security review](security.md) · [deploy](deploy.md)

[Back to the docs index](../README.md) · [Deploy](deploy.md)

## The pieces outside the stack

- **Web app:** https://wish-tree.upayan.dev (Amplify app `d2odpkg7ro7n0k`, branch `main`). DNS is in Cloudflare: the `wish-tree` CNAME to Amplify, one certificate CNAME, and three SES DKIM CNAMEs.
- **Email:** SES sends from `noreply@wish-tree.upayan.dev` (domain identity `SES_SENDER_DOMAIN`). The account is in the SES sandbox, so every recipient must be a verified address listed in `SES_SANDBOX_RECIPIENTS`.
- **Config:** `/wish-tree/dev/config` in SSM Parameter Store holds the deploy settings that CI uses. Update it with `aws ssm put-parameter --overwrite` when `.env` changes.
- **CI roles (not in the stack):** an IAM OIDC provider for GitHub and the roles `wish-tree-github-infra-deploy` and `wish-tree-github-deploy`. Their trust policy uses the repo's immutable subject `repo:Cheetos-gif@182199486/wish-tree@1500922246:ref:refs/heads/main`. Recreate them if the repo is renamed or moved.
- **NGO staff:** after an NGO user signs up, run `STAGE=dev ./scripts/seed-demo.sh link <email> <ngoId>`.

## Known state

- **Deployed:** the `dev` stage, in account 936274645053, region `ap-southeast-2`. Web app: https://wish-tree.upayan.dev. There is no `prod` stage yet.
- **Images:** CloudFront is blocked until AWS verifies the account (issue #28). Keep `CDN_MODE=api` in the SSM config until then ([AWS account limits](aws-account.md)).
- **AI pipeline:** implemented in `backend/src/handlers/pipeline/` (owner: @RK-NerdyBirdy). It must skip upload ids that start with `demo-`. It reads handwriting with Bedrock vision. Textract is not used. On 19 Dec 2026 Bedrock refused every call on this account (`Operation not allowed`, issue #36): [what it is and what to do](aws-account.md#bedrock-says-operation-not-allowed). Retest before relying on the AI step.
- **Deploys:** a merge to `main` deploys by itself ([deploy](deploy.md)).
- **Demo data:** `scripts/seed-demo.sh` fills a deployed stack with sample data. Use it for demos and NGO staff linking.
- **Issues:** open issues carry a severity label from `P0-blocker` to `P3-low` and one `area:` label.

**Next:** [security review](security.md)
