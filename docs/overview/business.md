# The business view

> **In short:** a specific wish makes people want to give, but it can expose the child. NGOs match wishes and donors by hand today. Wish Tree does the reading, the privacy step and the matching, and the NGO stays in control. Nothing here is proven with a real NGO yet.
>
> **Next:** [the product](product.md) · [how it is built](../architecture/overview.md)

[Back to the docs index](../README.md)

## The problem

- **Specific wishes work.** A gift drive gets more help when a donor can grant one named wish, such as "a cycle to ride to school", instead of giving to a general fund.
- **Specific wishes carry risk.** A letter often shows the child's name, school, face or home area. Putting it online as it is puts the child at risk.
- **The matching is manual.** NGO staff read letters, type them up, remove private details, track who claimed what and chase the gifts. This takes many hours in a busy season.

## What Wish Tree does about it

- **It reads the letter for the NGO.** An AI step reads handwriting in Hindi and English and writes a short wish card.
- **It hides private details first.** The card has no names, school or address, and faces in the photo are blurred.
- **The NGO decides.** Nothing is public until NGO staff check it against the original letter.
- **One donor per wish.** A claim locks the wish, so two donors never buy the same gift.
- **Gifts go to the NGO.** The donor never learns where the child lives.
- **The loop closes.** The donor follows the gift and gets a thank-you note.
- **Built for India.** Hindi and English everywhere, prices in rupees, and a large, simple layout for small phones.

## Typical alternatives

This table compares typical ways to run a gift drive. It is based on general knowledge, not on a study, and it does not describe any named company or program.

| Approach                       | How it typically works                                       | Typical strengths                | Typical gaps that Wish Tree tries to close                                  |
| ------------------------------ | ------------------------------------------------------------ | -------------------------------- | --------------------------------------------------------------------------- |
| Paper "angel tree" tags        | Wish tags hang in an office or shop. Donors take one.        | Personal, simple, no technology. | Only people on site can join. Tracking is by hand. Tags can get lost.       |
| Letter adoption programs       | Volunteers type up letters and post them for donors.         | Specific wishes, wide reach.     | Much manual typing and checking. Privacy depends on each volunteer.         |
| Bulk toy or supply drives      | Donors give general items. The NGO sorts and hands them out. | Easy to give. Large volumes.     | Gifts may not match what each child wants. Donors see little of the result. |
| Cash crowdfunding              | Donors give money to a campaign. The NGO buys the items.     | Flexible for the NGO.            | Less personal. Some donors want to give a gift, not money.                  |
| Public wishlists on shop sites | The NGO posts a list of items. Donors buy and ship them.     | Easy to buy and ship.            | Lists are per NGO, not per child. Little privacy review. No thank-you loop. |

## Who would pay, and for what

These are **ideas only**. None of them is built, priced or tested.

- **Customers:** NGOs and children's homes that run gift drives, and companies that run staff giving drives with an NGO partner.
- **Value for the NGO:** fewer hours spent typing and checking letters, fewer lost or doubled gifts, and a clear record of each gift.
- **Value for the donor:** a specific wish, proof that the gift arrived, and a thank-you note.
- **Possible revenue ideas:** a free tier for small NGOs, a paid tier for large drives, a sponsored drive for a company's staff, or a grant for the platform.

## What it costs to run

The main cost drivers, from the services the stack uses ([architecture overview](../architecture/overview.md)):

- **AI reading:** one Amazon Bedrock call and one Amazon Rekognition call per letter.
- **Requests and storage:** AWS Lambda, API Gateway, DynamoDB and S3. These grow with traffic and the number of photos.
- **Email:** Amazon SES, one email per claim and per delivery.
- **Guard:** the stack has an AWS budget of $10 a month with email alerts. API limits are low on purpose.

We have not measured the cost per wish yet.

## Risks

| Risk                      | What could happen                                                     | What reduces it today                                                                                                                                                                                                                                                                  |
| ------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI mistakes               | The AI misreads a wish or misses a name.                              | NGO staff check every wish against the original before it is public.                                                                                                                                                                                                                   |
| Names in the photo        | The redacted photo blurs faces but not handwritten names.             | Staff review the picture and turn down a letter that shows private details.                                                                                                                                                                                                            |
| Children's data law       | Rules on children's data, such as India's data protection law, apply. | Originals stay private, are deleted on rejection, and never leave the API. The hackathon uses sample data only, processed in Sydney. The optional Gemini fallback sends photos to Google, so it stays off for real data. Hosting in India and a legal review come before real letters. |
| Fake NGOs                 | Someone poses as an NGO to collect gifts.                             | Only an admin can link an account to an NGO. There is no public NGO sign-up.                                                                                                                                                                                                           |
| Seasonality               | Most giving happens around festivals and the year end.                | None yet. A drive can run at any time of year.                                                                                                                                                                                                                                         |
| Donors who do not deliver | A donor claims a wish and never sends the gift.                       | The NGO sees which wishes are claimed and when. There is no automatic reminder yet.                                                                                                                                                                                                    |

## How we would measure success

No numbers exist yet. With a real NGO, we would track:

- the time from upload to a published wish,
- the share of wishes that get claimed, and how fast,
- the share of claimed wishes that reach the child,
- how many wishes staff turn down, and why,
- how many AI cards staff had to correct.

**Next:** [how it is built](../architecture/overview.md)
