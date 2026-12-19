# The API

> **In short:** the API is a set of REST routes on API Gateway. Each route runs one small Go function. The routes, their inputs and their errors are defined in one file, [`openapi/openapi.yaml`](../../openapi/openapi.yaml). This page is a summary of it.
>
> **Next:** [data and privacy](data-and-privacy.md) · [adding an API route](../development/conventions.md#adding-an-api-route)

[Back to the docs index](../README.md) · [Architecture overview](overview.md)

## Routes

The full contract, schemas and errors are in [`openapi/openapi.yaml`](../../openapi/openapi.yaml). "Auth" is the Cognito group a caller needs.

| Method | Path                                   | Auth         | Handler                  | What it does                                                                     |
| ------ | -------------------------------------- | ------------ | ------------------------ | -------------------------------------------------------------------------------- |
| GET    | `/health`                              | none         | `health`                 | Liveness check                                                                   |
| POST   | `/upload-url`                          | ngo          | `uploadUrl`              | Presigned POST form for one letter or thank-you photo (10 MB cap, 5 min)         |
| GET    | `/wishes`                              | none         | `listWishes`             | Wish board: `status` (default `Open`), `city`, `minPrice`, `maxPrice`, page      |
| GET    | `/wishes/{wishId}`                     | none         | `getWish`                | One public wish. Wishes in review or turned down are a 404                       |
| POST   | `/wishes/{wishId}/claim`               | donor        | `claimWish`              | `Open` → `Claimed` (atomic). Emails the donor the NGO drop-off address           |
| GET    | `/me/wishes`                           | donor        | `listMyWishes`           | The caller's claimed wishes, newest first, paged                                 |
| GET    | `/me/wishes/{wishId}`                  | donor        | `getMyWish`              | One of the caller's claimed wishes, with its progress                            |
| GET    | `/ngo/wishes`                          | ngo          | `listNgoWishes`          | The caller's NGO wishes, optional `status`, paged (review queue, dashboard)      |
| GET    | `/ngo/wishes/{wishId}`                 | ngo          | `getNgoWish`             | One wish for review, with a 5-minute link to the original letter while in review |
| GET    | `/ngo/profile`                         | ngo          | `getNgoProfile`          | The caller's NGO name, city and drop-off address. `404` until set                |
| PUT    | `/ngo/profile`                         | ngo          | `putNgoProfile`          | Set them. A new address is queued (SQS) for email to donors of `Claimed` wishes  |
| PUT    | `/wishes/{wishId}/review`              | ngo          | `reviewWish`             | Edit wish text, city, age, gift idea or price while `PendingReview`              |
| POST   | `/wishes/{wishId}/approve`             | ngo          | `approveWish`            | `PendingReview` → `Open`                                                         |
| POST   | `/wishes/{wishId}/reject`              | ngo          | `rejectWish`             | `PendingReview` → `Rejected` with a reason. Deletes the original letter          |
| PATCH  | `/wishes/{wishId}/status`              | ngo          | `updateStatus`           | `Claimed` → `GiftReceived` → `Delivered`. `Delivered` emails the donor           |
| GET    | `/push/config`                         | none         | `getPushConfig`          | Whether push notifications are on, and the VAPID public key the browser needs    |
| PUT    | `/push/subscriptions`                  | ngo or donor | `savePushSubscription`   | Turn on notifications for this browser, with the kinds and language chosen       |
| DELETE | `/push/subscriptions/{subscriptionId}` | signed in    | `deletePushSubscription` | Turn them off for one of the caller's browsers                                   |
| POST   | `/push/test`                           | ngo or donor | `sendTestPush`           | Send a test notification to every device of the caller                           |

## How the API behaves

- **Token.** The frontend must send the Cognito **ID token** (not the access token) as `Authorization: Bearer <idToken>`. The handlers read `cognito:groups`, `email`, `name` and `custom:ngoId`, which only the ID token carries.
- **Groups.** Every confirmed self sign-up is added to `donor` by the post-confirmation trigger. NGO staff are set up by an admin ([deploy](../operations/deploy.md), step 10): group `ngo` plus the `custom:ngoId` attribute. Users can read `custom:ngoId` but can't change it; only an admin can. Each handler checks `cognito:groups` and answers `403` for the wrong group, and an `ngo` user without `custom:ngoId` gets `403` ("No NGO is linked to your account yet"). NGOs can only touch their own wishes (`403` otherwise).
- **Claim without a drop-off address.** If the NGO has no profile or no address yet, the claim still succeeds, no email is sent, and the response has `dropOffAvailable: false` plus a `notice` to show the donor. When the NGO later saves its address with `PUT /ngo/profile`, donors of its `Claimed` wishes get it by email.
- **Throttling.** Stage: 10 requests/s, burst 20. `POST /wishes/{wishId}/claim`, `POST /upload-url` and `PUT /push/subscriptions`: 2 requests/s, burst 5. `POST /push/test`: 1 request/s, burst 2. Over the limit, API Gateway answers `429` with code `too_many_requests`. Limits are in `API_THROTTLE` in the stack.
- **Status flow.** `PendingReview` → `Open` → `Claimed` → `GiftReceived` → `Delivered`, one step at a time, or `PendingReview` → `Rejected`. Anything else is `409`. Every move is a DynamoDB conditional write on the current status, so two donors can't claim the same wish: the second gets `409`.
- **Emails.** Sent with SES as plain text. If sending fails, the status change still stands and the response says `emailSent: false`. The donor profile is created from the token (`email`, `name`) on the first claim.
- **Push notifications.** Off until `VAPID_PUBLIC_KEY` is set ([deploy](../operations/deploy.md#turn-on-push-notifications)); until then `GET /push/config` says `enabled: false` and saving a subscription or sending a test is `409`. NGO staff may choose `letterReady` (a new letter is waiting for review) and `wishClaimed`; donors `giftReceived` and `delivered`. A claim, a status change or a new letter queues an event with ids only (SQS); a worker sends the notifications, so no request waits on a push service. A notification has a fixed line of text in English or Hindi and a link into the app, never a name, letter text or address, because it passes through the browser's push service. The endpoint must belong to a known browser push service (Google, Mozilla, Apple, Microsoft), so the worker never calls any other host. An account may have up to 10 devices. A subscription the push service reports gone is deleted. Before each NGO notification the worker checks in Cognito that every subscriber is still in the `ngo` group with that `custom:ngoId`; the subscriptions of anyone removed from the NGO are deleted.
- **City names.** Tidied on review and approve and in the board filter (trimmed, single spaces, each word capitalized), so `new delhi` finds `New Delhi`.
- **Pagination.** `limit` (1 to 50, default 20) and an opaque `cursor`; responses are `{ "data": [...], "meta": { "hasNext", "nextCursor" } }`. Pass `nextCursor` back as `cursor`. Wishes without a price are left out when a price filter is set.
- **Errors.** Always `{ "error": { "code", "message", "details"? } }` with `code` one of `validation_error`, `unauthorized`, `forbidden`, `not_found`, `conflict`, `too_many_requests`, `internal_error`. API Gateway's own validation and auth errors use the same shape.

The privacy rules for responses, uploads, original letters and logs are on [data and privacy](data-and-privacy.md).

**Next:** [data and privacy](data-and-privacy.md)
