# The web app

> **In short:** one React app serves visitors, donors and NGO staff. It is mobile first, in English and Hindi, and checked for accessibility on every page. Each user sees only the pages for their group.
>
> **Next:** [the API it calls](api.md) · [conventions for changing it](../development/conventions.md)

[Back to the docs index](../README.md) · [Architecture overview](overview.md)

React 18, Vite, TypeScript, Tailwind and React Router, in `frontend/`. Mobile first, large text, plain words, one main action per screen.

| Route                        | Who   | Page                                                                  |
| ---------------------------- | ----- | --------------------------------------------------------------------- |
| `/`                          | all   | Wish board, filter by city and price band                             |
| `/wishes/:wishId`            | all   | One wish; donors grant it after a confirm step                        |
| `/sign-in`                   | all   | Sign in, sign up, confirm email, forgot password, new password, MFA   |
| `/wishes/:wishId/claimed`    | donor | Thank you, where to send the gift, what happens next                  |
| `/my-wishes`                 | donor | Wishes I granted                                                      |
| `/wishes/:wishId/status`     | donor | Progress of one wish, and the thank-you note when delivered           |
| `/ngo`                       | ngo   | Dashboard: counts by status, next steps                               |
| `/ngo/upload`                | ngo   | Upload letter photos (several at once, progress, retry)               |
| `/ngo/wishes`                | ngo   | Letters by status (to check, on the board, granted, delivered, ...)   |
| `/ngo/wishes/:wishId/review` | ngo   | Original letter next to the redacted card; edit, publish or turn down |
| `/ngo/wishes/:wishId`        | ngo   | A granted wish: gift received, thank-you note upload, delivered       |
| `/ngo/profile`               | ngo   | NGO name, city and drop-off address                                   |
| `/notifications`             | both  | Push notifications on this device: on or off, what to send, a test    |

How it is built:

- **Auth.** `amazon-cognito-identity-js` (SRP, so the password never leaves the browser). The API gets the Cognito ID token. Tokens are kept in `sessionStorage` (gone when the tab closes), never `localStorage`. They are short-lived (ID and access 15 minutes, refresh 1 day) and sign-out revokes the refresh token ([sign-in tokens](../operations/security.md#sign-in-tokens)). Routes are guarded by group; the API checks the group again.
- **API client.** `openapi-fetch` typed from the generated `shared/src/api/openapi.gen.ts`, with React Query for caching and retries. Uploads use the presigned POST form with XHR for progress.
- **Languages.** English and Hindi with `react-i18next` (`src/i18n/en.ts`, `hi.ts`); the switch is in the header and the choice is remembered. The Hindi text was reviewed in full on 20 Dec 2026 (issue #11); `src/i18n/parity.test.ts` keeps the two languages in step (same keys and `{{placeholders}}`, no empty text).
- **Accessibility.** WCAG AA contrast (darker berry shades for text and buttons), 44 px tap targets, visible focus, a skip link, labelled fields with hints and errors linked by `aria-describedby`, focus moves to each new page title, the current navigation tab (also for the pages that belong to it, such as one wish) is highlighted and marked `aria-current="page"`, reduced motion respected. axe-core runs on every page in the tests. jsdom can't compute colours, so the contrast rule runs in a real browser instead: `pnpm test:contrast` opens every page state in English and Hindi, including error states, and fails on any text below WCAG AA.
- **Install.** `frontend/public` has the tree icon: `favicon.svg`, `favicon.ico` (16, 32 and 48 px), `apple-touch-icon.png` (180 px), and 192 and 512 px PNGs plus a maskable 512 px PNG in `icons/`. `manifest.webmanifest` makes the site installable, with shortcuts to the wish board, my wishes and the NGO dashboard. Amplify serves it as `application/manifest+json` and the SPA rewrite leaves these files alone. Chrome's install event is caught before React mounts and offered in a small banner. The Install button shows only after the browser fires `beforeinstallprompt`, which Chrome does only while the app can be installed and is not installed yet, so desktop Chrome shows it too. iOS, which has no install dialog, gets the Add to Home Screen steps instead. Nothing shows inside the installed app (`display-mode: standalone`, `window-controls-overlay` or `minimal-ui`, or `navigator.standalone` on iOS), and the banner goes away when Chrome moves the tab into the app window after an install. Not now hides the banner for 30 days.
- **Speed.** Each route is its own chunk, so donors never download the NGO screens. Fonts are self-hosted.
- **Security.** No `dangerouslySetInnerHTML`. Images show only from the CDN address (CloudFront or the image API, redacted) or, for the original letter, an `https` S3 link from the API; anything else is dropped. Sign-in redirects only go to same-site paths: a link with a control character (browsers drop a tab or newline, so `/\t/evil.com` would leave the site) is refused, and the path is resolved the way the browser will before it is used (`safeNextPath` in `src/lib/urls.ts`). Amplify sends a strict Content Security Policy (no inline script or style; only the stack's API, Cognito, CDN and letters bucket; service workers and the web app manifest only from the site itself) plus HSTS, `nosniff`, `X-Frame-Options: DENY` and a strict referrer policy (`infra/lib/security-headers.ts`).
- **Offline and updates.** A build ships `/sw.js`, bundled from `src/sw/sw.ts` by `vite.sw.ts` with the list of built files. It keeps this build's scripts, styles and the app shell, so the app opens offline, and a banner says when the device is offline. It never caches anything per user: API answers, redacted pictures, original letters and presigned links all go straight to the network (`src/sw/rules.ts`), so the next person on a shared phone can't see them. A new version waits until the "new version" banner's Refresh button. Dev servers only register the worker with `LOCAL_SERVICE_WORKER=1`, and then it caches nothing. `src/pwa/pwa.browser.test.ts` checks a real build in Chromium: it passes Chromium's install check, keeps only the build's own files, and opens with no network.
- **Push notifications.** `/notifications` (in the menu only when `GET /push/config` says push is on) asks for permission only when the switch is pressed, subscribes with the server's VAPID public key and saves the subscription with the chosen kinds and the site language. The service worker shows the server's generic text and opens the linked page, reusing an open tab. Sign-out removes the device from the account first, and when another account signs in on the same browser the old subscription is dropped. iOS only delivers to an installed app (16.4 or later); the page says so. The menu link says whether this device gets them: On when the signed-in account turned push on here, Blocked when the browser blocks notifications for the site, otherwise Off. It follows the switch, other tabs and the browser's site settings without a reload, and if the browser lost the subscription the device record is cleared so the link says Off.

## Look and feel

The look is "holiday post": airmail stripes, postcards, stamps and a handwritten wish. The colours and fonts live in `frontend/tailwind.config.js` and `frontend/src/index.css`. The diagrams in `docs/assets` and the email layout still use the earlier palette.

| Name     | Colour    | Use                                                                                   |
| -------- | --------- | ------------------------------------------------------------------------------------- |
| paper    | `#F6EFE3` | Page background (also the manifest and `theme-color`)                                 |
| card     | `#FFFDF8` | Cards and postcards                                                                   |
| sunken   | `#EFE6D6` | Inputs, empty boxes, the "waiting for review" badge                                   |
| line     | `#E3D6C2` | Borders, dividers, ruled lines                                                        |
| berry    | `#D9564A` | Decoration only. Text and buttons use `berry-700` `#C0392F` / `berry-800` `#9E2E25`   |
| marigold | `#E9A93B` | Decoration only. Text uses `marigold-700` `#7A5200`                                   |
| pine     | `#2F5D46` | Links, focus ring, the banner, delivered wishes. Page titles use `pine-800` `#22463A` |
| sky      | `#8EC5E8` | Decoration only. Text uses `sky-800` `#22496B` (gift received)                        |
| stamp    | `#F6D3D3` | Stamp background                                                                      |
| ink      | `#2A2622` | Text. Secondary text uses `ink-soft` `#5E564E`                                        |

`ink-muted` (`#8A8178`) is defined but not used for any text: it is 3.1 to 3.8:1 on the page colours, under the 4.5:1 that WCAG AA needs. Placeholders and the "rejected" badge use `ink-soft`.

Fonts: Fraunces for headings and page titles, Inter for body text, Kalam for the wish (it has Devanagari, so a Hindi wish is handwritten too), Courier Prime for stamps and postmarks (English words and numbers only, Hindi falls back to Inter), and Noto Sans Devanagari for Hindi. Icons are Phosphor duotone.

The postcard pieces are shared: `.stamp`, `.postmark` (`Postmark.tsx`), `.ruled` (faint lines under handwriting), `.airmail` (the stripe), `RibbonBow.tsx` (a claimed wish) and `Mascot.tsx`. The mascot and the sparkles are in `frontend/src/assets/brand`; `mascot-peek.svg` has no stripe, the stripe is CSS so it can run the full width. `.watermark` puts two faint stars behind donor pages. `Decor.tsx` scatters faint inline-SVG sparkles, gifts and bows behind every page (Layout puts it in `<main>`, below the mascot on the home page, and clips sideways overflow). `Logo.tsx` is the wordmark with `tree.png` between the two words; The footer in `Layout.tsx` repeats `gift-line.png` (a row of gifts) side by side across the full width, faded to 40%. `tree.png` is imported with `?no-inline`: under 4 kB Vite would turn it into a `data:` URL, and the Content Security Policy has no `data:` in img-src. The contrast audit hides the stars, `.decor` and the ruled lines, which axe cannot see through (reasons in `frontend/e2e/contrast.mjs`). Buttons (`.btn-*`) are pills, like the nav tabs and filter chips.

**Next:** [the API](api.md)
