# Data and privacy

> **In short:** the original letter photo stays in a private bucket and only the NGO that uploaded it can see it, for review. Everything public is a redacted copy and an allowlist of fields. Logs hold no names, emails or letter text.
>
> **Next:** [the AI pipeline](ai-pipeline.md) · [security review](../operations/security.md)

[Back to the docs index](../README.md) · [Architecture overview](overview.md)

## What is stored

| Where                        | What                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DynamoDB `Wishes`            | Wish id, NGO id, status, city, wish text (names removed), age, gift idea, price, the key of the original photo, the redacted image link, the donor id once claimed, the thank-you note link, dates, the reject reason.                                                                    |
| DynamoDB `NGOs`              | NGO id, name, city, contact email and drop-off address.                                                                                                                                                                                                                                   |
| DynamoDB `Donors`            | Donor id, name and email, created from the sign-in token on the first claim.                                                                                                                                                                                                              |
| DynamoDB `PushSubscriptions` | Per browser that turned on notifications: user id, NGO id for NGO staff, the push service URL and the browser's two encryption keys, the kinds chosen, the language, dates. No name or email. Deleted when the user turns notifications off or the push service reports the browser gone. |
| S3 letters bucket (private)  | Original letter photos (`letters/`) and original thank-you photos (`thank-you/`).                                                                                                                                                                                                         |
| S3 redacted bucket           | Copies with faces blurred (`wishes/`, `thank-you/`). This is the only bucket the public can read, through CloudFront or the image API.                                                                                                                                                    |
| Cognito                      | Accounts: email, name, password check data, group, and `custom:ngoId` for NGO staff.                                                                                                                                                                                                      |

The types are in `shared/src/` (`wish.ts`, `ngo.ts`, `donor.ts`). The letters bucket and its access-log bucket are kept when the stack is deleted ([deploy notes](../operations/deploy.md#notes)).

## Who sees what

| Data                      | Visitor | Donor who claimed it          | NGO that owns it                             | Other NGOs               |
| ------------------------- | ------- | ----------------------------- | -------------------------------------------- | ------------------------ |
| Published wish card       | Yes     | Yes                           | Yes                                          | Yes, on the public board |
| Wish waiting for review   | No      | No                            | Yes                                          | No                       |
| Original letter photo     | No      | No                            | Yes, for 5 minutes per link, while in review | No                       |
| Who claimed a wish        | No      | Only that it is theirs        | No (only that it is claimed)                 | No                       |
| NGO drop-off address      | No      | Yes, by email and on its page | Yes                                          | No                       |
| Thank-you note (redacted) | No      | Yes                           | Yes                                          | No                       |

Every response is built field by field in `backend/internal/wish/view.go`.

## How the API keeps it private

- **Privacy.** Public responses are an allowlist: no original letter key, donor, NGO id, child name, school or address. NGO responses never include the original letter key or the donor either. Emails only link redacted images, through CloudFront or the image API.
- **Uploads.** Staff pick JPEG or PNG photos. Before upload the browser turns each photo upright from its EXIF orientation, caps the longest side at 2048 px and re-encodes it as a JPEG at quality 85, which drops all EXIF (location, device, time). A photo it cannot decode fails on screen. `POST /upload-url` returns a presigned POST form whose policy pins the key, the content type (`image/jpeg` for every prepared photo) and a 10 MB size cap, so S3 itself refuses anything else. The browser posts every form field, then the file last. Why 2048 px and quality 85, and why this is not a server-side step: issue #21.
- **Original letters.** Only the owning NGO sees one, through `GET /ngo/wishes/{wishId}` while the wish is in review: a presigned GET link that lasts 5 minutes and is sent with `Cache-Control: no-store`. Turning a letter down deletes the original.
- **Logs.** JSON logs with two-week retention. A redacting handler removes email addresses and fields such as names, letter text, addresses and tokens before anything is written. API access logs hold only request id, time, route, status and latency.
- **Push notifications.** A notification goes through the browser maker's push service (Google, Mozilla, Apple or Microsoft), so it carries only a fixed line of text and a link into the app: no child's name, letter text, address or donor. The payload is encrypted for the browser, and the push service URL and keys are never returned by the API.
- **Where it is processed.** In the stack's AWS region, Sydney on the current account, outside India. The dev stage holds sample data only. The optional Gemini fallback (issue #36) sends letter photos to Google, so it stays off for real data. See [where letters are processed](../operations/security.md#where-letters-are-processed).
- **Each NGO sees only its own wishes.** Every NGO route checks the caller's `custom:ngoId` and answers `403` for another NGO's wish.

## Redaction

- **Text.** The AI step writes the wish text without child, parent, sibling, teacher or school names, addresses, landmarks, phone numbers, emails or social media handles ([the AI pipeline](ai-pipeline.md)).
- **Faces.** Amazon Rekognition finds faces in the photo, and the pipeline blurs each one before it writes the copy to the redacted bucket.
- **Limit: writing in the photo.** The redacted photo is the letter with faces blurred. Names written on the letter are not blurred. NGO staff check the picture and turn down a letter whose photo shows private details (reason "Has private or unsafe details").
- **People check.** Nothing is public until NGO staff publish it. Turning a letter down deletes the original photo.

**Next:** [the AI pipeline](ai-pipeline.md)
