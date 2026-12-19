# AWS account limits

> **In short:** the project's AWS account comes from "Sign up for AWS (new)". It is locked to one region (Sydney), has no cross-region features and no Textract, and CloudFront waits on account verification. Email is in the SES sandbox.
>
> **Next:** [the live dev stage](live-dev-stage.md) · [deploy](deploy.md)

[Back to the docs index](../README.md) · [Deploy](deploy.md)

## Account limits in the new AWS experience

An account created through [Sign up for AWS (new)](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html) is preconfigured, and three of its limits change this stack. Check them before the first deploy.

- **One region, and you do not choose it.** AWS assigns the region from the contact country: India maps to Asia Pacific (Sydney) `ap-southeast-2`. Changing the contact address does not move it, and `ap-south-1` is refused. Set `WISH_TREE_REGION` to the project's region, or activate advanced features. See [AWS Regions for your projects](https://docs.aws.amazon.com/accounts/latest/reference/project-regions.html).
- **No cross-region features.** A Bedrock `in.`, `apac.` or `global.` inference profile is one, so use a plain model id in the project region. The code supports both.
- **Textract needs the Paid Plan.** The pipeline therefore reads handwriting with Bedrock vision alone, which it needs anyway for Hindi, and the stack grants no Textract action.
- **CloudFront needs account verification.** A new account gets `Your account must be verified before you can add new CloudFront resources` from CloudFormation. Open an AWS Support case (Account and billing, Account Activation, Account Verification). Until AWS answers, set `CDN_MODE=api`. The stack then serves redacted images through a small public API Gateway (`ImageApi`, stage `img`) that reads only `wishes/*` and `thank-you/*` from the redacted bucket. It has no edge cache. Switch back with `CDN_MODE=cloudfront` after verification, then re-seed or migrate stored `redactedImageUrl` values, because they hold the old host. Tracked in issue #28.

## CloudFront and `CDN_MODE=api`

CloudFront is blocked until AWS verifies the account (issue #28). Keep `CDN_MODE=api` in the SSM config until then ([the live dev stage](live-dev-stage.md)). The setting is read in `infra/lib/config.ts`.

## The SES sandbox

New accounts are in the SES sandbox: email goes only to verified addresses. The live dev stage is still in the sandbox. Step 6 of [the first deploy](deploy.md#the-first-deploy-of-a-stack) explains how to verify addresses or ask AWS for production access. Lambdas may send only from `SES_SENDER_EMAIL`.

**Next:** [the live dev stage](live-dev-stage.md)
