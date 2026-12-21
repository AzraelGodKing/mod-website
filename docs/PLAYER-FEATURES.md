# Player features (Dec 2026)

Five features built together. All of them keep their data in the `DOWNLOADS_DB` D1 database
(tables are made on first use) and need no new bindings.

## Trending (home page)

`src/downloads/trending.mjs`. The hourly cron ranks mods by new downloads and Steam subscribers
over the last 7 UTC days (site clicks + Thunderstore, Nexus and Steam gains from `site_downloads_daily`
and `store_daily`) and saves it in the D1 `site_values` table as `trending`. `/api/trending` serves it.
"Popular this week" is the 7-day total; "Rising fast" is growth over the 7 days before (a floor of 5
keeps tiny numbers from topping the list). A mod needs 5 in the week to rank.

## Game update watch

`src/gamewatch/watch.mjs`. Each hour the cron reads every game's public Steam build from
`api.steamcmd.net` and names it from the newest Steam announcement with a version number in its title.
A new build is a patch. Mod pages show "Works with the current version" or "Not checked yet" (from
`/api/game-watch`). A mod counts as checked when it was confirmed in /admin → Players after the patch,
or a new version was uploaded after it. Mark a hotfix build as minor in /admin to keep earlier checks.
Tables: `game_builds`, `mod_checks`.

## Follow on Discord

`src/follow/follow.mjs` and one follow page per game, `/<game>/follow/` (Turnstile action `follow`).
A player adds their Discord once and ticks every mod of that game they want; the "Follow on Discord"
button on a mod page opens that page with the mod ticked (`?mod=<slug>`). Saving a game's page replaces
that game's picks only, so one webhook can follow mods in all three games, each set kept on its own page.
Every ping (and the first "now following" message) links to `/<game>/follow/?t=<token>`, which opens the
follower's current picks to change them without Turnstile (`/api/follow/manage`); the token is the proof.
For DMs the token is only ever sent in Discord, never to the browser, so the confirm step can't be skipped.

- **Webhook (always on):** a player pastes a channel webhook from their own server. The site posts a
  "now following" message straight away, which proves the link works.
- **Direct message (optional):** set the `DISCORD_BOT_TOKEN` secret (a bot in your Discord server) and,
  optionally, `DISCORD_INVITE` (the server's invite link). Players give their Discord user id; the bot
  sends a confirm link first. Discord only lets a bot DM people who share a server with it.

The hourly cron compares live download versions with the ones it saw last hour (`follow:seen` in D1 `site_values`)
and messages every confirmed follower once per new version. Every message has a stop link. A deleted
webhook or a closed DM removes the follow. /admin → Players → Discord followers lists every webhook or DM
(only the last digits of a webhook are shown) with its mods: Remove stops it, a mod's × stops just that mod.
Table: `mod_follows`.

## Player reviews

`src/reviews/reviews.mjs`, the "Player reviews" box on mod pages (Turnstile action `review`).
One review per visitor per mod (salted address hash, like the request board). Thumbs count at once;
a note (300 characters) shows only after it is approved in /admin → Players. Changing a note sends it
back to the queue. Table: `mod_reviews`.

## Mod packs

`src/packs/packs.mjs`. Every catalog now has a "Pack" tick box per mod. The pack bar downloads one zip
(`/download/<game>/bundle?mods=…`, the 7 Days server/player split is kept) and "Share pack" saves a
short link `/p/<id>` that opens `/pack/?id=<id>`. Ids come from the pack's contents, so the same picks
give the same link. Table: `mod_packs`.

Each zip downloaded from a pack page (`&pack=<id>`) bumps the pack's `downloads` and `last_download_at`.
Once a day, on the midnight UTC cron run, packs with no download for 183 days (about six months) are deleted; a pack nobody ever
downloaded counts from the day it was made. Admin › Players › Shared packs shows downloads, the last
download and the date each pack will be deleted.

## Turnstile

The widget (site key in `src/data/turnstile-sitekey.ts`) must allow the new actions `follow` and
`review`. Cloudflare's widgets accept any action name, so nothing needs changing unless the widget was
locked down.

## December 2026 extras

- **Follow a pack**: the pack page has "Follow this pack on Discord", which opens `/<game>/follow/?pack=<id>`
  with the pack's mods ticked.
- **Weekly digest**: the follow page's "How often?" step. Digest followers (`mod_follows.digest = 1`) have
  their updates queued in `follow_digest` and get one message on the Monday 00:00 UTC cron run
  (`sendDigests` in `src/follow/follow.mjs`).
- **Replies on reviews**: Admin › Players › Review notes › Reply. Stored in `mod_reviews.reply`, shown as
  "Azrael replied" under an approved note.
- **Works on this patch votes**: `src/gamewatch/votes.mjs`, table `patch_votes`, `/api/patch-votes`. One vote
  per visitor (salted IP hash) per mod per Steam build, so a new patch starts the count again. Admin shows
  👍/👎 per mod in Game patches, and "players say X broke" in Waiting on you until the mod is checked.
- **Pack load order (RimWorld)**: `packLoadOrder` in `src/data/load-order.mjs` orders the picks by their
  About.xml rules and lists missing requirements (Harmony) and clashes.
- **Often downloaded with**: `relatedMods` in `src/packs/packs.mjs`, worked out with the trending rows into
  `related` in D1 `site_values`, read through `/api/related?mod=`. A pair needs two shared packs; downloads add weight.
- **Site banner**: Admin › Overview › Site banner. `banner` in D1 `site_values`, public `/api/banner` (cached 60 s). It can end
  on its own; visitors can close it.
- **Weekly summary**: Admin › Overview › Weekly summary. Saves a Discord webhook as `summary:webhook` in D1 `site_values`;
  posts the week every Monday 00:00 UTC (`src/summary/weekly.mjs`). "Send one now" tests it.
- **Backup**: Admin › Overview › Download backup, `GET /api/admin/export`: every player-feature table as JSON
  (includes follower webhook links).
