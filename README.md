<p align="center">
  <a href="https://wish-tree.upayan.dev"><img src="docs/assets/hero.svg" alt="Wish Tree: a safe way to grant a child's wish" width="100%"></a>
</p>

<p align="center">
  <a href="https://wish-tree.upayan.dev"><b>Open the live site</b></a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/overview/business.md">Business view</a> ·
  <a href="docs/README.md">Documentation</a>
</p>

<p align="center"><i>Gifts for children, through the NGOs that care for them.</i><br><i>बच्चों के लिए तोहफ़े, उनकी देखभाल करने वाली संस्थाओं के ज़रिए</i></p>

Built for **Winter Hacks** (WeMakeDevs x AWS Builder Center).

## The problem

Gift drives work best when a donor can grant one specific wish. But a specific wish, shared as it is, can expose a child's name, face, school or home. Today, NGO staff read the letters, remove private details and match donors by hand.

## The idea

**Wish Tree turns a child's handwritten letter into a safe, public, claimable gift request in minutes.** Gifts go to the NGO, never to the child.

## How it works

![Six steps. 1, Letter: a child writes a wish by hand and NGO staff upload a photo. 2, AI reads and hides: it reads Hindi and English, removes names and blurs faces. 3, NGO reviews: staff check it against the letter and publish it. 4, Donor claims: one donor picks the wish. 5, Gift reaches the NGO: the donor sends the gift to the NGO, never to the child. 6, Thank-you note: staff give the child the gift and share a thank-you note.](docs/assets/how-it-works.svg)

Every wish moves along one path, one step at a time. Two donors can never claim the same wish.

![The life of a wish: Waiting for review, Open, Claimed, Gift received, Delivered. A letter can also be turned down, and then its photo is deleted.](docs/assets/wish-tree.svg)

## Who it is for

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>NGO staff</h3>
      Upload letter photos. Check each wish against the original, then publish it. Track every gift until it reaches the child.
    </td>
    <td width="33%" valign="top">
      <h3>Donors</h3>
      Pick one real wish, send the gift to the NGO, follow its progress, and get a thank-you note.
    </td>
    <td width="33%" valign="top">
      <h3>Visitors</h3>
      Browse the public wish board in English or Hindi. No account needed.
    </td>
  </tr>
</table>

## What makes it different

- **Reads handwriting in Hindi and English.** The whole site is in both languages too.
- **Privacy by design.** Wish cards have no names, schools or addresses. Faces are blurred. The original letter stays private.
- **The NGO stays in control.** Nothing is public until NGO staff approve it.
- **One donor per wish.** A claim locks the wish, so no gift is bought twice.
- **The loop closes.** The donor follows the gift and gets a thank-you note.
- **Built for India.** Prices in rupees, large text, and a simple layout for small phones.

## How it compares

Typical ways to run a gift drive, based on general knowledge. [The business view](docs/overview/business.md#typical-alternatives) has more detail.

| Approach                 | Specific wish | Child's privacy checked | Works online | Donor sees the result |
| ------------------------ | :-----------: | :---------------------: | :----------: | :-------------------: |
| Paper "angel tree" tags  |      Yes      |         By hand         |      No      |        Rarely         |
| Letter adoption programs |      Yes      |         By hand         |    Often     |       Sometimes       |
| Bulk toy drives          |      No       |       Not needed        |  Sometimes   |        Rarely         |
| Cash crowdfunding        |      No       |       Not needed        |     Yes      |       Sometimes       |
| Public wishlists         |    Per NGO    |         Rarely          |     Yes      |        Rarely         |
| **Wish Tree**            |    **Yes**    | **AI, then NGO staff**  |   **Yes**    | **Yes, with a note**  |

## Where it stands today

- **Live:** a dev site at [wish-tree.upayan.dev](https://wish-tree.upayan.dev), with made-up sample data. The web app, the API and the AI step are deployed there.
- **Not proven yet:** no real NGO has used it, and there is no production stage.
- **Sample data only:** letters are processed by AWS in Sydney, outside India. That is fine for made-up letters. Hosting in India comes before any real child's letter. [Security review](docs/operations/security.md#where-letters-are-processed).
- **Email is in test mode:** SES is still in the sandbox, so it reaches only verified test addresses. On the dev stage we verified three demo addresses and listed them in `SES_SANDBOX_RECIPIENTS`. We requested SES production access on 20 Dec 2026. The request is pending. [Deploy, step 6](docs/operations/deploy.md#the-first-deploy-of-a-stack).
- **Images skip the CDN for now:** CloudFront waits on AWS account verification, so a small image API serves the redacted pictures.

## The business view

- **Customers:** NGOs and children's homes that run gift drives, and companies that run staff giving with an NGO partner.
- **Value:** fewer hours spent typing and checking letters, no doubled gifts, and proof that each gift arrived.
- **Cost drivers:** one AI reading and one face check per letter, plus AWS requests, storage and email. A $10 monthly budget alert guards the dev stage.
- **Revenue ideas** (not built): a free tier for small NGOs, a paid tier for large drives, or company-sponsored drives.
- **Risks:** AI mistakes, children's data law, fake NGOs, and giving that peaks in festival season. [The business view](docs/overview/business.md#risks) says how each is handled today.

## Team

|                                                                                                     | Name                          | GitHub                                               | LinkedIn                                                |
| --------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------- | ------------------------------------------------------- |
| <img src="https://github.com/upayanmazumder.png?size=100" width="60" alt="Upayan's GitHub picture"> | Upayan Mazumder (team leader) | [@upayanmazumder](https://github.com/upayanmazumder) | [LinkedIn](https://www.linkedin.com/in/upayanmazumder/) |
| <img src="https://github.com/Cheetos-gif.png?size=100" width="60" alt="Chitrita's GitHub picture">  | Chitrita Gahlot               | [@Cheetos-gif](https://github.com/Cheetos-gif)       | [LinkedIn](https://www.linkedin.com/in/chitritagahlot/) |
| <img src="https://github.com/swayam5342.png?size=100" width="60" alt="Swayam's GitHub picture">     | Swayam                        | [@swayam5342](https://github.com/swayam5342)         | [LinkedIn](https://www.linkedin.com/in/swayam5342/)     |
| <img src="https://github.com/RK-NerdyBirdy.png?size=100" width="60" alt="Maneet's GitHub picture">  | Maneet Gupta                  | [@RK-NerdyBirdy](https://github.com/RK-NerdyBirdy)   | [LinkedIn](https://www.linkedin.com/in/maneet-gupta/)   |

## Go deeper

| If you want to know…                        | Read                                                   |
| ------------------------------------------- | ------------------------------------------------------ |
| What the product does and its privacy rules | [The product](docs/overview/product.md)                |
| The market, risks and metrics               | [The business view](docs/overview/business.md)         |
| How it is built                             | [Architecture overview](docs/architecture/overview.md) |
| How to run it on your laptop (Docker only)  | [Getting started](docs/development/getting-started.md) |
| How it is deployed                          | [Deploy](docs/operations/deploy.md)                    |
| Everything else                             | [The documentation index](docs/README.md)              |

AI coding agents: read [`AGENTS.md`](AGENTS.md) first.
