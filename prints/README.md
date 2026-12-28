# prints.azraelsmods.com

Azrael's 3D print shop. Visitors browse prints, look through photos, watch the time-lapse
of each one, and send a request. Nothing is paid on the site: each request lands in
`/admin` (and in Discord, if a webhook is set) and Azrael replies with a price.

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
| `PRINTS_ORDER_WEBHOOK` | No | A Discord webhook. Each new request is posted there (mentions are turned off). Put it on the deploy agent, or `npx wrangler secret put PRINTS_ORDER_WEBHOOK --config prints/wrangler.jsonc`. |

## API

| Route | Who | What |
| --- | --- | --- |
| `GET /api/shop` | Shop | Settings and published items. |
| `POST /api/order` | Shop | `{ name, contact, itemId?, quantity?, color?, message? }`. 5 a minute per visitor. |
| `GET /media/<key>` | Shop | A photo or video. |
| `GET /item/<slug>` | Shop | The shop page for one item, with its title and picture in the link preview. |
| `/api/admin/*` | Admin | `login`, `logout`, `catalog` (GET/PUT), `upload` (PUT, one file up to 20 MB), `upload/start`, `upload/part`, `upload/complete`, `upload/abort`, `media/cleanup`, `orders`, `orders/<id>` (PATCH/DELETE). Needs the login cookie or `Authorization: Bearer <ADMIN_TOKEN>`. |

## Local

`npm run dev:prints -- --var ADMIN_TOKEN:test` and open http://localhost:8787/admin.
Tests: `node --test test/prints.test.mjs`.
