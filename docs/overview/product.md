# The product

> **In short:** Wish Tree turns a child's handwritten wish letter into a safe gift request that one donor can claim. NGO staff check every wish before it is public. Gifts go to the NGO, never to the child.
>
> **Next:** [the business view](business.md) · [how it is built](../architecture/overview.md)

[Back to the docs index](../README.md)

## What it does

NGO staff upload photos of children's handwritten wish letters. An AI step on AWS reads each letter in Hindi or English. It writes the wish, the child's age, a gift idea and a rough price, without names, schools or addresses. It also blurs faces in the photo. NGO staff check each wish against the original letter, then publish it or turn it down.

Donors browse a public wish board in English or Hindi. A donor grants a wish and sends the gift to the NGO. The NGO marks the gift received, then delivered, and can upload a thank-you note. The donor gets an email when they claim a wish and when the gift is delivered.

## Who uses it

| Who       | What they do                                                                                           | How they get an account                                                |
| --------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| NGO staff | Upload letters, check and publish wishes, set the drop-off address, mark gifts received and delivered. | They sign up, then an admin links them to their NGO (group `ngo`).     |
| Donors    | Browse the board, claim a wish, send the gift to the NGO, follow its progress, see the thank-you note. | They sign up in the app. Every new account is a donor (group `donor`). |
| Visitors  | Browse the public wish board and read single wishes. They need no account.                             | None.                                                                  |

## How a wish moves

![Six steps: Letter, AI reads and hides, NGO reviews, Donor claims, Gift reaches the NGO, Thank-you note](../assets/how-it-works.svg)

Each wish has one status. It moves one step at a time, in this order:

![The life of a wish: Waiting for review, Open, Claimed, Gift received, Delivered, or Turned down](../assets/wish-tree.svg)

The same flow as a text diagram (the names are the values in the code, `WishStatus`):

```mermaid
stateDiagram-v2
    [*] --> PendingReview: the AI step makes a wish card
    PendingReview --> Open: NGO staff publish it
    PendingReview --> Rejected: NGO staff turn it down
    Open --> Claimed: one donor claims it
    Claimed --> GiftReceived: the gift reaches the NGO
    GiftReceived --> Delivered: the child gets it
    Rejected --> [*]
    Delivered --> [*]
```

Any other move is refused. Two donors can never claim the same wish: the second one gets an error.

## The privacy rules

These rules are in the code today. [Data and privacy](../architecture/data-and-privacy.md) has the detail.

- **The original letter stays private.** Only the NGO that uploaded it can see it, and only while the wish waits for review. Turning a letter down deletes the photo.
- **The public sees an allowlist.** A public wish shows only the wish text, age, city, gift idea, price, status, dates and the redacted picture. It never shows a name, school, address, NGO id or donor.
- **Gifts go to the NGO.** The donor gets the NGO's drop-off address by email. No one gets the child's address.
- **Logs hold no personal data.** Email addresses, names, letter text and addresses are removed before anything is written to a log.
- **Each NGO sees only its own wishes.** A request for another NGO's wish is refused.

## Languages

The whole web app is in English and Hindi. The language switch is in the header, and the app remembers the choice. The AI step reads letters in Hindi (Devanagari), Hinglish (Hindi in Latin letters), English or a mix, and keeps a Hindi wish in Hindi. A native speaker still needs to check the Hindi text of the app.

## Where it stands today

- **Live:** a dev site at https://wish-tree.upayan.dev, with sample data only. The sample NGOs, children and letters are made up.
- **Not proven yet:** no real NGO has used it. There is no production stage.
- **Email:** the AWS account is in the SES sandbox, so email reaches only verified test addresses.
- **Images:** CloudFront waits on AWS account verification, so redacted images are served through a small image API for now ([AWS account limits](../operations/aws-account.md)).
- **Built for:** the Winter Hacks hackathon (WeMakeDevs x AWS Builder Center).

**Next:** [the business view](business.md)
