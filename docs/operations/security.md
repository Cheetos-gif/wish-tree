# Security review

> **In short:** every synth runs cdk-nag, a checker for AWS security rules. We fixed most findings and accepted a few, each with a written reason. The app side has a strict Content Security Policy, private originals and logs without personal data. Letters are processed in Sydney, outside India; whether that is allowed is still open.
>
> **Next:** [data and privacy](../architecture/data-and-privacy.md) · [the web app's security](../architecture/web-app.md)

[Back to the docs index](../README.md)

## Infrastructure (cdk-nag)

`synth:check` runs cdk-nag. Findings we fixed: least-privilege IAM with explicit actions (no `grant*` wildcards), SES scoped to the sender identity, Bedrock scoped to one model (or one inference profile and its model), PITR on all tables, S3 access logs for both buckets, API access logs, optional TOTP MFA, latest Node runtime. Findings we accepted, with the reason in `acceptNagFindings()` in the stack:

| Rule            | Why it is accepted                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------ |
| IAM4 (Lambda)   | `AWSLambdaBasicExecutionRole` only writes CloudWatch Logs                                                          |
| IAM4 (API)      | API Gateway's account role for access logs, the documented managed policy                                          |
| IAM5            | `letters/*`, `thank-you/*`, `wishes/*` prefixes; Rekognition needs `*`; an inference profile's model in any region |
| COG2            | MFA is optional so demo donors can sign up; NGO staff should turn it on                                            |
| COG8            | Cognito Plus is billed per user, over the $10 budget                                                               |
| APIG2           | Request validators are in the OpenAPI definition, which cdk-nag can't see                                          |
| APIG3, CFR2     | WAF costs more than the budget; throttling limits abuse instead                                                    |
| APIG6           | Execution logs can hold request bodies and can't get a retention; access logs are on                               |
| CFR1            | No country restriction needed for redacted images                                                                  |
| CFR3            | CloudFront standard logs need an ACL bucket; the origin bucket has S3 access logs                                  |
| CFR4            | The default `cloudfront.net` certificate can't set a minimum TLS; needs a custom domain                            |
| S1 (log bucket) | The access-log bucket doesn't log itself                                                                           |

IAM Access Analyzer `validate-policy` found nothing in the 19 inline role policies of `WishTree-dev` (19 Dec 2026). Run it again after any IAM change and before a `prod` deploy: [check the IAM policies](deploy.md#check-the-iam-policies). Uploads are capped at 10 MB by the presigned POST policy. The browser strips EXIF and resizes photos, but only the web app does this: the presigned POST still accepts any JPEG or PNG up to 10 MB from anyone holding a form. If a second client ever uploads, bring back a server-side check (issue #21).

## Where letters are processed

On the current account, children's letters are stored and processed in **Asia Pacific (Sydney) `ap-southeast-2`, outside India**. The letters bucket, the pipeline Lambda, Rekognition (face detection), Bedrock (reading the letter, `amazon.nova-pro-v1:0` as a plain in-region model id) and the DynamoDB tables all run there.

This is a limit of the account, not a choice: a "Sign up for AWS (new)" project is locked to Sydney for India and has no cross-region features, so `ap-south-1` and Bedrock `in.` or `apac.` inference profiles can't be used ([AWS account limits](aws-account.md)).

**Still open (issue #12):** whether processing in Sydney is acceptable under India's Digital Personal Data Protection Act (DPDP). Decide this before real children's letters are uploaded; until then, use sample data only. If India-only processing is a hard rule, activate advanced features on the account to choose `ap-south-1` (Mumbai), and pick a model offered in-region there or through an `in.` inference profile, which routes only between Mumbai and Hyderabad. `apac.` and `global.` profiles may send letters to other countries.

In general: letters are processed in `WISH_TREE_REGION`, and Bedrock runs in `BEDROCK_REGION` (default: the same region), or anywhere in a cross-region profile's geography.

## Where the other security rules are

- Privacy of responses, uploads, originals and logs: [data and privacy](../architecture/data-and-privacy.md).
- Sign-in tokens, image sources and HTTP security headers: [the web app](../architecture/web-app.md).
- Throttling, groups and status checks: [the API](../architecture/api.md#how-the-api-behaves).
- Who may run AWS commands and deploy: golden rule 3 in [`AGENTS.md`](../../AGENTS.md).
