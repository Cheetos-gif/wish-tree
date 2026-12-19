# Security review

> **In short:** every synth runs cdk-nag, a checker for AWS security rules. We fixed most findings and accepted a few, each with a written reason. The app side has a strict Content Security Policy, private originals and logs without personal data. Letters are processed in Sydney, outside India, so the hackathon uses sample data only; India-only hosting is future work.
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

**Decision (issue #12, 19 December 2026):**

- **Sample data only for the hackathon.** The dev stage holds made-up NGOs, children and letters (`scripts/seed-demo.sh`). Don't upload a real child's letter to it.
- **Processing stays in Sydney.** The account keeps its one region. Sydney is fine for made-up letters. Whether India's Digital Personal Data Protection Act (DPDP) allows real children's letters to be processed there is not decided, and doesn't need to be while the data is made up.
- **India-only hosting is future work.** This account is locked to Sydney. Before real letters are uploaded, use an account that can choose `ap-south-1` (Mumbai), for example by activating advanced features, and pick a model offered in-region there or through an `in.` inference profile, which routes only between Mumbai and Hyderabad. `apac.` and `global.` profiles may send letters to other countries.

In general: letters are processed in `WISH_TREE_REGION`, and Bedrock runs in `BEDROCK_REGION` (default: the same region), or anywhere in a cross-region profile's geography.

### The Gemini fallback sends letters outside AWS

Issue #36 adds a fallback reader for when Bedrock fails: the pipeline sends the letter photo to Google's Gemini Flash instead. That photo leaves AWS and goes to Google, which decides where it is processed. It is off by default. It runs only when Bedrock fails and only when its API key is stored as a SecureString in SSM Parameter Store for that stage.

Keep it off for real children's letters: don't store the key for a stage that holds them. With sample data it may be on.

## Sign-in tokens

**Where they live.** In the browser's `sessionStorage`: never `localStorage`, never a cookie. They are gone when the tab closes, and live in memory for the page if storage is blocked. A script running on the page can read `sessionStorage`, so one cross-site scripting bug would expose a session. The defence is to keep such a bug out (a strict Content Security Policy with `script-src 'self'` and no inline script, no `dangerouslySetInnerHTML`) and to limit what a stolen token is worth:

| Token         | Lifetime   | Cognito default | Used for                                   |
| ------------- | ---------- | --------------- | ------------------------------------------ |
| ID token      | 15 minutes | 1 hour          | Sent to the API on every call              |
| Access token  | 15 minutes | 1 hour          | Not used by the app                        |
| Refresh token | 1 day      | 30 days         | Gets new ID tokens while the tab is in use |

These are set on the user pool client (`accessTokenValidity`, `idTokenValidity`, `refreshTokenValidity` in `infra/lib/wish-tree-stack.ts`). The app refreshes the ID token by itself, so people notice nothing until the refresh token's day is up and they sign in again.

**Signing out** revokes the refresh token at Cognito (token revocation is enabled on the client), so a copy of it stops working at once, and then clears the storage. If Cognito does not answer within 3 seconds, the app signs out on this device anyway. ID and access tokens that were already issued cannot be revoked and stay valid until they expire, at most 15 minutes.

**Not done:** keeping tokens in `httpOnly`, `Secure`, `SameSite` cookies. That needs a small backend for the frontend to hold them, which is more to build, run and pay for than this app warrants today. Revisit it if the app ever handles more than children's wishes, or if an XSS finding makes the stored tokens a real risk (issue #17).

## Where the other security rules are

- Privacy of responses, uploads, originals and logs: [data and privacy](../architecture/data-and-privacy.md).
- Sign-in tokens, image sources and HTTP security headers: [the web app](../architecture/web-app.md).
- Throttling, groups and status checks: [the API](../architecture/api.md#how-the-api-behaves).
- Who may run AWS commands and deploy: golden rule 3 in [`AGENTS.md`](../../AGENTS.md).
