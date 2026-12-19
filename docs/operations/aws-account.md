# AWS account limits

> **In short:** the project's AWS account comes from "Sign up for AWS (new)". It is locked to one region (Sydney), has no cross-region features and no Textract, and CloudFront waits on account verification. Bedrock can also be blocked on a new account until AWS authorizes it. Email is in the SES sandbox.
>
> **Next:** [the live dev stage](live-dev-stage.md) · [deploy](deploy.md)

[Back to the docs index](../README.md) · [Deploy](deploy.md)

## Account limits in the new AWS experience

An account created through [Sign up for AWS (new)](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html) is preconfigured, and three of its limits change this stack. Check them before the first deploy.

- **One region, and you do not choose it.** AWS assigns the region from the contact country: India maps to Asia Pacific (Sydney) `ap-southeast-2`. Changing the contact address does not move it, and `ap-south-1` is refused. Set `WISH_TREE_REGION` to the project's region, or activate advanced features. See [AWS Regions for your projects](https://docs.aws.amazon.com/accounts/latest/reference/project-regions.html).
- **No cross-region features.** A Bedrock `in.`, `apac.` or `global.` inference profile is one, so use a plain model id in the project region. The code supports both.
- **Textract needs the Paid Plan.** The pipeline therefore reads handwriting with Bedrock vision alone, which it needs anyway for Hindi, and the stack grants no Textract action.
- **CloudFront needs account verification.** A new account gets `Your account must be verified before you can add new CloudFront resources` from CloudFormation. Open an AWS Support case (Account and billing, Account Activation, Account Verification). Until AWS answers, set `CDN_MODE=api`. The stack then serves redacted images through a small public API Gateway (`ImageApi`, stage `img`) that reads only `wishes/*` and `thank-you/*` from the redacted bucket. It has no edge cache. Switch back with `CDN_MODE=cloudfront` after verification, then re-seed or migrate stored `redactedImageUrl` values, because they hold the old host. Tracked in issue #28.
- **Bedrock can be blocked on a new account.** Every model call fails with `ValidationException: Operation not allowed` until AWS authorizes the account, and only AWS can do that. See [Bedrock says "Operation not allowed"](#bedrock-says-operation-not-allowed). Tracked in issue #36.

## CloudFront and `CDN_MODE=api`

CloudFront is blocked until AWS verifies the account (issue #28). Keep `CDN_MODE=api` in the SSM config until then ([the live dev stage](live-dev-stage.md)). The setting is read in `infra/lib/config.ts`.

## Bedrock says "Operation not allowed"

**Symptom.** The pipeline logs `bedrock extraction attempt failed` with `ValidationException` (HTTP 400), and any direct call fails the same way, for every model and every region:

```bash
aws bedrock-runtime converse --model-id amazon.nova-pro-v1:0 --region ap-southeast-2 \
  --messages '[{"role":"user","content":[{"text":"Say OK"}]}]'
# ValidationException: Operation not allowed
```

**Confirm it is this block and not our setup.**

```bash
aws bedrock get-foundation-model-availability --model-id amazon.nova-pro-v1:0 --region ap-southeast-2
```

If `authorizationStatus` is `NOT_AUTHORIZED` while `agreementAvailability`, `entitlementAvailability` and `regionAvailability` are `AVAILABLE`, the account itself is not authorized for Bedrock. The Bedrock console playground then shows "Your account verification is in progress". Two more signs, both reported by other users with the same error: every Bedrock on-demand inference quota is 0 (`aws service-quotas list-service-quotas --service-code bedrock --region ap-southeast-2`), and the error is a `ValidationException`, not an `AccessDeniedException`.

**It is not IAM, the Free plan policy or the model id.** An IAM or service control policy block would be an `AccessDeniedException`. The Free plan's service control policy allows `bedrock:*` ([the policy](https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html)). The error is the same for every model and region, text-only calls included.

**What to do.** There is no self-service fix. AWS Support has to authorize the account, and reports on AWS re:Post put that at days to a few weeks with no promised time.

1. Open or update a Support case under Account and billing, then Account, not Technical, and ask for it to be routed to the **Bedrock service team**. Paste the `get-foundation-model-availability` output above, the failing `converse` call and the playground message. Ask for an escalation if it sits unassigned.
2. Give the deadline (the hackathon) and say that a lack of Bedrock authorization is the only blocker.
3. Retest with the command above after any reply from AWS.

**What does not help** (reported by others with the same error): trying other models or regions, launching an EC2 instance, switching IAM users or roles, and upgrading from the Free plan to the Paid plan. Do not upgrade to try it; a Paid plan can bill beyond the credits.

**Meanwhile.** A letter the AI cannot read still becomes a wish waiting for review, with an empty text that NGO staff type from the original letter, and a failure that does not end that way goes to the pipeline's dead-letter queue and sends an email ([the AI pipeline](../architecture/ai-pipeline.md#when-something-fails)). The seeded demo wishes (`scripts/seed-demo.sh`) do not need Bedrock.

## The SES sandbox

New accounts are in the SES sandbox: email goes only to verified addresses. The live dev stage is still in the sandbox. Step 6 of [the first deploy](deploy.md#the-first-deploy-of-a-stack) explains how to verify addresses or ask AWS for production access. Lambdas may send only from `SES_SENDER_EMAIL`.

**Next:** [the live dev stage](live-dev-stage.md)
