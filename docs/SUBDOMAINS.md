# Subdomains

Each is its own small Worker, deployed by `scripts/ci-deploy.sh` after the main site. A failed subdomain deploy leaves the rest live.

| Site | Folder | What it does |
| --- | --- | --- |
| kats.azraelsmods.com | `kats/` | Kat's RICS chat coin catalog (see `kats/README.md`). |
| docs.azraelsmods.com | `docs-site/` | Guides for Modwright and Survivor's Toolkit, built on request from each repo's `README.md` (one page per `##` section) and `CHANGELOG.md`. GitHub copies are cached 10 minutes; the last good copy is kept a week in case GitHub is down. |
| live.azraelsmods.com | `live/` | OBS overlay. `/` builds an `/overlay?...` link; the overlay cycles through picked mods (from `/releases.json`) and Kat's RICS lists (from `kats.azraelsmods.com/data/*.json`). A milestones card counts downloads from `/api/stats` and alerts when a picked mod passes one; a blood moon card counts down from the in-game day at `poi.azraelsmods.com/api/poi/day`. |
| poi.azraelsmods.com | `poi/` | Private. Which player holds which POI on Azrael's 7 Days to Die server, posted by the POI Registry server mod. Password-protected with `POI_VIEW_TOKEN`; not linked from the main site or the public status page. One endpoint is open: `/api/poi/day` gives only the in-game day number, for the overlay's blood moon countdown. See `poi/README.md`. |
| prints.azraelsmods.com | `prints/` | Azrael's 3D print shop. Items with photos and time-lapse videos, order numbers and Ko-fi checkout (the main site's `/api/kofi` pays the order named in the Ko-fi message; PayPal optional), and `/admin` to add items, drop in photos and videos and answer requests. Everything lives in the `azraels-prints` R2 bucket, so it uses no KV. See `prints/README.md`. |
| status.azraelsmods.com | `status/` | Cron every 5 minutes checks each site, the download list, a few mod files per run (round robin), and the tool releases (every 30 min). A day of history is kept in D1 (`azraels-status`; it used KV until Dec 2026). A service is down after 2 failed runs in a row. |

- Local: `npm run dev:docs`, `npm run dev:live`, `npm run dev:status`, `npm run dev:poi`, `npm run dev:prints`.
- Private mods: a `mod.json` with `"private": true` is skipped by the catalog build, so it gets no page, count, download link, release, feed item, sitemap entry, badge or status check (`isPrivateMod` in `src/downloads/latest.mjs`).
- Status alerts: set `STATUS_WEBHOOK_URL` (a Discord webhook) on the deploy agent. Without it the page still works, it just doesn't ping.
- The Ko-fi link and subdomain list shared with the main site are in `src/data/links.mjs`.
