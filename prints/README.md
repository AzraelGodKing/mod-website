# prints.azraelsmods.com

Azrael's 3D print shop. Visitors browse prints, look through photos, watch the time-lapse
of each one, and order. Every order gets a number like `AP-7KQ4MX`. A print with a price is
paid straight away on Ko-fi (or PayPal, once its keys are added); a custom request lands in
`/admin` (and Discord, if a webhook is set), Azrael types in a total and sends the buyer its
pay link.

## Adding prints

1. Open **prints.azraelsmods.com/admin** and sign in with the azraelsmods.com admin password.
2. **+ New item**, give it a name, then drop photos and time-lapse videos on the dashed box
   (or click it to pick files, or paste a photo). Phones work too.
3. Fill in price, colours and so on, and tick **Show in the shop**. Everything saves by itself.

- Photos are turned the right way up and shrunk to 2400 px (JPEG) in the browser before
  upload, with a 640 px WebP thumbnail for the grid. GIFs go up as they are.
- Videos go up untouched, in 20 MB pieces, so a long time-lapse is fine (up to 4 GB). Keep
  the tab open until the bar finishes. MP4 (H.264) plays in every browser; iPhone HEVC `.mov`
  files may not play in Chrome or Firefox.
- The cover frame of a video is taken from near the end, so it shows the finished print.
- The first photo or video is the cover. Drag tiles, or use the arrows, to reorder.
- **Feature it** puts an item first, and its time-lapse loops at the top of the shop.
- Removing a photo doesn't delete the file straight away. **Shop settings → Remove unused
  files** clears out anything no item uses (files from the last day are kept).

## Ko-fi (the default checkout)

Ko-fi payment links can't carry a message, so the pay page shows the order number and total
with Copy buttons and asks the buyer to paste the number into the Ko-fi message. Ko-fi sends
every payment to the one webhook on the account, **azraelsmods.com/api/kofi** (already set up for
the Supporters page). That route now looks for an order number (`AP-XXXXXX`, any case, dash
optional) in the message:
- Found, or no number but the payer's email is an unpaid order's email and the amount is that
  order's exact total: the order is marked **Paid via Ko-fi** (transaction id, payer, and
  shipping address if Ko-fi collected one), the buyer's pay page flips to "Paid" on its own,
  Discord gets a "Paid" ping, and the payment is **not** listed on /donors.
- Less than the total: kept on the order ("$20 received, not the full total yet"); a second
  payment that covers the rest marks it paid.
- Anything else is a normal donation, as before.

The main site binds the shop's R2 bucket (`PRINTS` in the root `wrangler.jsonc`) for this.
In Shop settings: Ko-fi on/off and the Ko-fi page link. Keep Ko-fi's currency the same as
the shop's.

## PayPal (optional, off until its keys are added)

1. At developer.paypal.com, sign in with the PayPal business account, open **Apps & Credentials**,
   and create an app (start on **Sandbox** to test, then do the same on **Live**).
2. Put its Client ID and Secret on the deploy agent as `PAYPAL_CLIENT_ID` and
   `PAYPAL_CLIENT_SECRET` (plus `PAYPAL_ENV=sandbox` while testing), or set them with
   `npx wrangler secret put <NAME> --config prints/wrangler.jsonc`.
3. **Shop settings** in /admin then says "Connected to PayPal". The shipping fee there is added
   once to every order for a priced item.

How it works:
- The order number is sent to PayPal as the **Invoice ID** (and the SKU and description), so
  search for it in PayPal's Activity, and it's on the buyer's receipt.
- The price is always taken from the stored order, never from the browser.
- The buyer's pay page is `/pay/<order id>?t=<token>`; only that link opens it. Copy it from the
  order in /admin (**Copy pay link**) after typing a total for a custom request.
- After PayPal confirms the payment, the order is marked **Paid** with the transaction id,
  the payer's PayPal email and the shipping address, its status moves to Printing, and
  Discord gets a "Paid" message. A capture for a different amount is not marked paid.
- Without the two secrets, or with the PayPal box unticked, the shop takes requests only.

## Emails to buyers

The order form asks for an email (required) and a Discord name (optional). When an order is
switched to **Printing** in /admin, the buyer gets a short "your order AP-… is printing" email;
at **Shipped** they get another, with the tracking note from the order card if you typed one.
Each goes out once (switching back and forth doesn't repeat it); **Send again** resends.
Replies go to the Contact email in Shop settings. Paying doesn't move the status, so the
Printing email only goes out when you switch it.

## After delivery: claims, retiring and removing details

Switch an order to **Received** once it's delivered. The buyer gets a "delivered" email with a
link to their order page, where for **14 days** (Shop settings → After delivery) they can ask
for a reprint or refund. A claim needs a short description and 1-4 photos; photos are stored
privately under `claims/<order id>/` and only show in /admin. A claim moves the order to
**Claim**, pings Discord, and shows **Reprint it / Refund it / Decline** on the order card.
Each answer emails the buyer. Reprint sends the order back to Printing; Refund (send the
money back yourself from Ko-fi or PayPal) and Decline retire it.

The hourly cron retires a Received order with no claim when its window ends. **90 days**
after an order is Retired, Done or Declined (setting "Days after retiring to remove the
buyer's details", 0 = keep), it wipes the name, email, Discord, messages, notes, tracking,
payer name/email, shipping address and claim photos. The order number, item, amount, dates
and transaction ID stay as the sale record. The Privacy and Terms pages read both numbers
from Shop settings, so they always match.

Sending uses [Resend](https://resend.com) (free for 3,000 emails a month, 100 a day):
1. Sign up, **Domains → Add domain** `mail.azraelsmods.com` (a subdomain, as Resend recommends; already done and verified), and add the DNS records it shows in
   Cloudflare DNS (they don't touch the website or any email you receive).
2. **API Keys → Create**, with "Sending access".
3. Put `RESEND_API_KEY` and `PRINTS_EMAIL_FROM` (e.g. `Azrael's Prints <orders@mail.azraelsmods.com>`)
   on the deploy agent, or `npx wrangler secret put <NAME> --config prints/wrangler.jsonc`.

**Free-plan limit and queue.** The site counts what it sends (`meta/email-usage.json`). Past
100 in a UTC day or 3,000 in a month, an email waits in `email-queue/` instead of failing,
and the hourly cron (`7 * * * *`) sends waiting emails, oldest first, once the day (or month)
resets. That's 7 PM New York time for the daily reset. A quota error from Resend queues the
email too. The order card shows "waiting", and /admin and Discord get a note: "Hey, the shop
has sent X emails this month… Upgrade to a paid Resend plan". Discord hears at most once a
day while emails wait, and once a month at 80% of the monthly allowance. After upgrading,
set `PRINTS_EMAIL_DAILY_LIMIT` and `PRINTS_EMAIL_MONTHLY_LIMIT` to the new plan's numbers.

Cloudflare's own Email Service works too (add a `send_email` binding named `EMAIL` and set
`PRINTS_EMAIL_FROM`), but it can only email any address on the Workers Paid plan.

## Storage

One R2 bucket, `azraels-prints` (binding `PRINTS`). `scripts/ci-deploy.sh` creates it if it
is missing. No KV, so the account's daily KV limit is not touched.

| Key | What |
| --- | --- |
| `catalog.json` | Shop settings and every item. Written only when the admin page saves. |
| `media/<yyyy-mm>/<id>-<name>.<ext>` | Photos, thumbnails, videos, video covers. Served at `/media/...`, cached for a year, with byte ranges so videos seek. |
| `orders/<time>-<id>.json` | Order requests. |

R2's free tier is 10 GB of storage with no charge for downloads, which is a lot of
time-lapses; a 1080p minute is roughly 50 to 150 MB.

## Secrets

| Name | Needed | What |
| --- | --- | --- |
| `ADMIN_TOKEN` | Yes | The `/admin` password. `ci-deploy.sh` copies the main site's `ADMIN_TOKEN` across on each deploy. |
| `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET` | For checkout | From the PayPal REST app. |
| `RESEND_API_KEY`, `PRINTS_EMAIL_FROM` | For emails | Resend key and the From line. Without them orders still work; /admin says nobody was emailed. |
| `PAYPAL_ENV` | No | `sandbox` to use PayPal's test accounts. Unset means live. |
| `PRINTS_ORDER_WEBHOOK` | No | A Discord webhook. Each new request is posted there (mentions are turned off). Put it on the deploy agent, or `npx wrangler secret put PRINTS_ORDER_WEBHOOK --config prints/wrangler.jsonc`. |

## API

| Route | Who | What |
| --- | --- | --- |
| `GET /api/shop` | Shop | Settings and published items. |
| `POST /api/order` | Shop | `{ name, contact, itemId?, quantity?, color?, message? }`. 5 a minute per visitor. Answers `{ id, number, payUrl }`. |
| `GET /api/pay/<id>?t=` | Pay page | The order's number, items and total (no contact details). |
| `POST /api/pay/<id>/create`, `/capture` | Pay page | Start and finish the PayPal payment. Body `{ t, paypalOrderId? }`. |
| `GET /media/<key>` | Shop | A photo or video. |
| `GET /item/<slug>` | Shop | The shop page for one item, with its title and picture in the link preview. |
| `/api/admin/*` | Admin | `login`, `logout`, `catalog` (GET/PUT), `upload` (PUT, one file up to 20 MB), `upload/start`, `upload/part`, `upload/complete`, `upload/abort`, `media/cleanup`, `orders`, `orders/<id>` (PATCH/DELETE). Needs the login cookie or `Authorization: Bearer <ADMIN_TOKEN>`. |

## Local

`npm run dev:prints -- --var ADMIN_TOKEN:test` and open http://localhost:8787/admin.
Tests: `node --test test/prints.test.mjs`.
