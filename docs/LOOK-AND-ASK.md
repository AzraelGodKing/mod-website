# Site look and "Ask the mods"

## How the pages are built

- **Astro** renders every page to static HTML at build time, as before.
- **Vue 3 islands** (`@astrojs/vue`) handle the interactive parts that every page shares:
  - `src/components/vue/CommandPalette.vue`: the header search (Ctrl+K / ⌘K). Searches every mod from
    `/search-index.json` and asks questions through `/api/ask`. Other scripts open it with
    `document.dispatchEvent(new CustomEvent("palette:open", { detail: { mode: "ask", query, mod } }))`.
  - `src/components/vue/ThemeToggle.vue`: dark (default) / light switch, kept in `localStorage`.
- **Tailwind CSS v4** (`@tailwindcss/vite`) styles the new shell (header, footer, home page, palette).
  `src/styles/app.css` is the one stylesheet entry. Its layer order is
  `theme, legacy, revamp, utilities`: the older page CSS (`site.css`) sits in `legacy`, the `revamp`
  layer maps it onto the design tokens, and Tailwind utilities win over both.
  Tailwind's full reset is not loaded (it would undo the older styles); elements under a `.tw` class
  get a small reset instead, so add `tw` to any new block built only from utilities.
- **Design tokens** live at the top of `app.css` (`--bg`, `--panel`, `--line`, `--ink`, `--muted`, ...)
  with a `[data-theme="light"]` set. Each game sets `--game` on `body[data-game]`; each mod page keeps its
  own `--accent` from `src/data/themes.ts`.
- **Page transitions**: CSS `@view-transition` (no script). **Instant clicks**: a `speculationrules`
  block prefetches same-site pages on hover (Base.astro).
- **Cloudflare Web Analytics** (no cookies): set `PUBLIC_CF_BEACON_TOKEN` at build time to add the beacon.
  Without it nothing is added.

## Ask the mods

`POST /api/ask` (`src/ask/ask.mjs`), shown in the search palette and as "Ask about this mod" on mod pages.

1. The build writes `/ask-corpus.json` (`src/pages/ask-corpus.json.ts`): every public mod's description,
   guide sections, FAQ, compatibility notes, 7 Days commands and settings files, and recent changelog,
   in chunks (`src/ask/corpus.mjs`). Internal changelog lines are filtered with `publicNote()`.
2. The hourly cron embeds the chunks with Workers AI (`@cf/baai/bge-base-en-v1.5`) when the corpus hash
   changes and stores the vectors in the `STATS` KV namespace (`ask:vectors`). Until the first cron run
   after a deploy, ranking uses keywords only (BM25).
3. A question needs a Turnstile token (action `ask`, the site's existing widget and `TURNSTILE_SECRET`),
   is cached for a day per question, and is capped per visitor (20/day) and site-wide (250/day) in D1
   (`ask_usage` table). The best six chunks go to `@cf/google/gemma-4-26b-a4b-it`, which must cite them.

Cost: Workers AI's free allowance is 10,000 Neurons a day. A question is roughly 30 Neurons and a full
re-embed a few hundred, so the caps keep it inside the free tier. Raise `SITE_DAILY` only on Workers Paid.

Needs the `"ai": { "binding": "AI" }` binding in `wrangler.jsonc`. Without it, `/api/ask` answers 503.
