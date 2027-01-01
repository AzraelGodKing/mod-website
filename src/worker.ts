import catalogFile from "./data/catalog.json";
import labels from "./data/report-labels.json";
import { games } from "./data/games";
import { handleReport } from "./report/handle.mjs";
import { handleIssues } from "./report/issues.mjs";
import { ensureAskIndex, handleAsk } from "./ask/ask.mjs";
import { adminAuthorized, passwordMatches } from "./admin/auth";
import {
  activeSessions,
  authenticationOptions,
  clearedSessionCookie,
  createSession,
  deletePasskey,
  endAllSessions,
  endSession,
  endSessionById,
  listPasskeys,
  listSessions,
  registerPasskey,
  registrationOptions,
  sessionCookie,
  sessionId,
  sessionToken,
  sessionValid,
  verifyPasskey,
} from "./admin/passkeys";
import { collectStats, rosterFromCatalog, type Snapshot } from "./stats/collect.mjs";
import { NOT_READY, RETIRED_PAGES, compareVersions, isPrivateMod, fetchManifestFiles, latestDownloads, parseDownloadPath, releaseStatus, zipFor } from "./downloads/latest.mjs";
import { TOOLS, fetchGithubDownloads, fetchLatestRelease, parseToolPath, releasesPage, siteVersions, toolCounts } from "./downloads/tools.mjs";
import { belongsOn, bundleReadme, mergeZips, packReadme, pickedSlugs } from "./downloads/bundle.mjs";
import { indexInfo, installLabels } from "./data/sevendays-index";
import type { ModEntry } from "./data/mods";
import { BADGE_COLORS, compactNumber, downloadTotal, parseBadgePath, renderBadge } from "./badges/badge.mjs";
import { applyKofiPayment, kofiPayload, kofiWebhookBody } from "../prints/src/kofi.mjs";
import { deleteManual, listAll as listDonations, listPublic as publicDonors, manualDonation, parseKofi, recordDonation, setHidden as hideDonation, tokenMatches } from "./donors/donors.mjs";
import { deleteRequest, handleRequests, listAll as listRequests, updateRequest } from "./requests/requests.mjs";
import { dailyGains, recordReading } from "./downloads/daily.mjs";
import { trending, weekGains } from "./downloads/trending.mjs";
import { checkGameBuilds, confirmMods, gameBuilds, modChecks, modStatuses, unconfirmMod, updateBuild } from "./gamewatch/watch.mjs";
import { cleanWebhook, deliver, followCounts, followsFor, handleFollow, listFollowers, notifyFollowers, removeFollower, sendDigests } from "./follow/follow.mjs";
import { handlePatchVotes, patchVoteTotals } from "./gamewatch/votes.mjs";
import { BANNER_KEY, cleanBanner, liveBanner } from "./banner/banner.mjs";
import { SUMMARY_WEBHOOK_KEY, summaryFacts, summaryMessage } from "./summary/weekly.mjs";
import { deleteReview, handleReviews, listNotes, reviewTotals, setNoteStatus, setReply } from "./reviews/reviews.mjs";
import { deletePack, handlePacks, prunePacks, relatedMods, topPacks, touchPack } from "./packs/packs.mjs";
import { downloadHistory, isBot, modTrend, recordDownload, recordStoreDay, siteCounts, siteDownloadLog, withSiteCounts } from "./downloads/count.mjs";
import { siteStore } from "./store/site-store.mjs";
import { isDailyLimitError, limitResponse } from "./store/limits.mjs";

interface CatalogMod {
  slug: string;
  name: string;
  game: string;
  version: string;
  uploadedAt?: string;
  links: { steam: string | null; thunderstore: string | null; nexus: string | null };
}

// NEXUSMODS_API_KEY is a Worker secret. Without it, Nexus counts stay at the last stored value.
// ADMIN_TOKEN is the /admin password. Without it, only passkeys sign in.
// DOWNLOADS_DB counts clicks on our own Download buttons, and holds the admin passkeys and sessions.
// Without it, downloads still redirect and /admin accepts only the password as a Bearer token.
// ADMIN_ORIGIN is for local testing only: wrangler dev rewrites request URLs to the production
// host, so set it to http://localhost:8787 in .dev.vars to register passkeys locally.
// LINEAR_READ_KEY lists the open issues on mod pages; it falls back to LINEAR_API_KEY.
// KOFI_VERIFICATION_TOKEN is the token from Ko-fi's webhook settings. Without it, /api/kofi refuses every post.
// POI_ADMIN is a service binding to the PoiAdmin entrypoint of poi.azraelsmods.com. Without it,
// the admin page cannot show the POI ingest token.
// DISCORD_BOT_TOKEN switches on "Follow" by direct message (src/follow/follow.mjs); DISCORD_INVITE is the
// server link shown to players the bot can't reach yet. Without them, follows use server webhooks only.
type SiteEnv = Env & { DISCORD_BOT_TOKEN?: string; DISCORD_INVITE?: string; AI?: { run(model: string, input: unknown): Promise<unknown> }; KOFI_VERIFICATION_TOKEN?: string; PRINTS?: R2Bucket; PRINTS_ORDER_WEBHOOK?: string; LINEAR_READ_KEY?: string; LINEAR_API_KEY?: string; NEXUSMODS_API_KEY?: string; ADMIN_TOKEN?: string; ADMIN_ORIGIN?: string; DOWNLOADS_DB?: D1Database; POI_ADMIN?: PoiAdmin };

interface PoiAdmin {
  status(): Promise<{ tokenSet: boolean; receivedAt: string | null; minutesSinceReport: number | null; stale: boolean }>;
  ingestToken(): Promise<string | null>;
}

const noPoiBinding = () => adminJson(503, { error: "The POI site is not linked. Deploy with the POI_ADMIN service binding." });

// The binding fails until poi.azraelsmods.com has been deployed with the PoiAdmin entrypoint.
async function callPoi<T>(env: SiteEnv, call: (poi: PoiAdmin) => Promise<T>): Promise<Response | { value: T }> {
  if (!env.POI_ADMIN) return noPoiBinding();
  try {
    return { value: await call(env.POI_ADMIN) };
  } catch (error) {
    console.log(JSON.stringify({ event: "admin", result: "poi-error", error: String(error) }));
    return adminJson(502, { error: "poi.azraelsmods.com did not answer. Deploy it again, then retry." });
  }
}

type RefreshSource = "scheduled" | "manual" | "first-request";

interface StoredSnapshot extends Snapshot {
  source: RefreshSource;
  lastScheduled: string | null;
  warnings: string[];
}

interface ReportMod {
  gameName: string;
  modName: string;
  version: string;
  labelId?: string;
  gameLabelId: string;
}

// collect-mods.mjs already leaves private mods out; this keeps a stale catalog.json honest too.
const catalogMods = (catalogFile as { mods: CatalogMod[] }).mods.filter((mod) => !isPrivateMod(mod));
// Deprecated mod -> the mod that replaced it ("game/old" -> "game/new"), from collect-mods.mjs.
const modRedirects: Record<string, string> = (catalogFile as { redirects?: Record<string, string> }).redirects ?? {};

function reportCatalog() {
  const mods: Record<string, ReportMod> = {};
  for (const mod of catalogMods) {
    const key = `${mod.game}/${mod.slug}`;
    // A new mod can reach the catalog before its Linear label is added here.
    // Its reports keep the game and website labels instead of failing the Worker.
    const labelId: string | undefined = labels.mods[key as keyof typeof labels.mods];
    if (!labelId) console.warn(`No report label for ${key}; reports use the game label.`);
    const game = games.find((entry) => entry.slug === mod.game);
    const gameLabelId = labels.games[mod.game as keyof typeof labels.games];
    if (!game || !gameLabelId) throw new Error(`Missing game for ${key}`);
    mods[key] = {
      gameName: game.name,
      modName: mod.name,
      version: mod.version,
      ...(labelId ? { labelId } : {}),
      gameLabelId,
    };
  }
  return { websiteLabelId: labels.websiteLabelId, mods };
}

const catalog = reportCatalog();
const statsRoster = rosterFromCatalog(catalogMods);
const STATS_KEY = "snapshot";

// A manual refresh keeps lastScheduled, so the hourly cron timeline is unchanged.
async function refreshStats(env: SiteEnv, source: RefreshSource): Promise<StoredSnapshot> {
  const previous = await siteStore(env).get<StoredSnapshot>(STATS_KEY, "json");
  const warnings: string[] = [];
  const next = await collectStats(statsRoster, {
    fetch: (input, init) => fetch(input, init),
    nexusKey: env.NEXUSMODS_API_KEY,
    previous,
    log: (message) => {
      warnings.push(message);
      console.warn(`[stats] ${message}`);
    },
  });
  const stored: StoredSnapshot = {
    ...next,
    source,
    lastScheduled: source === "scheduled" ? next.lastFetched : (previous?.lastScheduled ?? null),
    warnings,
  };
  await siteStore(env).put(STATS_KEY, JSON.stringify(stored));
  if (env.DOWNLOADS_DB) {
    // The History tab charts the day-to-day change in these totals.
    await recordStoreDay(env.DOWNLOADS_DB, next.mods).catch((error) => console.warn(`[stats] daily totals not saved: ${error}`));
    // Every mod's running totals, this site's clicks included, for the per-day gains on /admin.
    const counts = await readSiteCounts(env);
    await recordReading(env.DOWNLOADS_DB, withSiteCounts(next, statsRoster, counts).mods).catch((error) =>
      console.warn(`[stats] reading not saved: ${error}`),
    );
  }
  console.log(JSON.stringify({ event: "stats", result: "refreshed", source, warnings: warnings.length }));
  return stored;
}

async function readStats(env: SiteEnv): Promise<StoredSnapshot> {
  return (await siteStore(env).get<StoredSnapshot>(STATS_KEY, "json")) ?? (await refreshStats(env, "first-request"));
}

// Site counts are read live from D1; the store counts come from the hourly snapshot.
async function readSiteCounts(env: SiteEnv): Promise<Record<string, number> | null> {
  if (!env.DOWNLOADS_DB) return null;
  try {
    return await siteCounts(env.DOWNLOADS_DB);
  } catch (error) {
    console.warn(`[downloads] site counts could not be read: ${error}`);
    return null;
  }
}

async function statsWithSite(env: SiteEnv, snapshot: StoredSnapshot): Promise<StoredSnapshot & { tools: ReturnType<typeof toolCounts> }> {
  const counts = await readSiteCounts(env);
  // Desktop tools have only this site's clicks; they stay out of the game totals.
  return { ...withSiteCounts(snapshot, statsRoster, counts), tools: toolCounts(counts) };
}

async function handleStats(request: Request, env: SiteEnv): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const { lastFetched, mods, games: gameStats, tools } = await statsWithSite(env, await readStats(env));
  const body = JSON.stringify({ lastFetched, mods, games: gameStats, tools });
  return new Response(request.method === "HEAD" ? null : body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}

// downloads.json is read on each request (edge-cached for five minutes), so a mod
// release reaches the download buttons without rebuilding the site.
async function currentDownloads() {
  return latestDownloads(catalogMods, await fetchManifestFiles((input, init) => fetch(input, init)));
}

async function handleDownloads(request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const body = JSON.stringify(await currentDownloads());
  return new Response(request.method === "HEAD" ? null : body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}

function badgeResponse(request: Request, svg: string, status: number, maxAge: number): Response {
  return new Response(request.method === "HEAD" ? null : svg, {
    status,
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": `public, max-age=${maxAge}`,
      "access-control-allow-origin": "*",
    },
  });
}

// README badges. GitHub's image proxy (camo) caches by these headers, so the
// counts update within the hour and the version within five minutes.
async function handleBadge(request: Request, env: SiteEnv, pathname: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const parsed = parseBadgePath(pathname);
  const key = parsed ? `${parsed.game}/${parsed.slug}` : "";
  if (!parsed || !catalogMods.some((mod) => `${mod.game}/${mod.slug}` === key)) {
    return badgeResponse(request, renderBadge("azraelsmods", "mod not found", BADGE_COLORS.missing), 404, 300);
  }
  if (parsed.kind === "version") {
    const version = (await currentDownloads())[key]?.version;
    const svg = version
      ? renderBadge("version", `v${version}`, BADGE_COLORS.version)
      : renderBadge("version", "not hosted", BADGE_COLORS.missing);
    return badgeResponse(request, svg, 200, 300);
  }
  const { mods } = await statsWithSite(env, await readStats(env));
  const total = downloadTotal(mods[key]);
  const svg = total
    ? renderBadge(total.label, compactNumber(total.value), BADGE_COLORS.downloads)
    : renderBadge("downloads", "n/a", BADGE_COLORS.missing);
  return badgeResponse(request, svg, 200, 3600);
}

// An older zip is checked with a HEAD first, so a version that was never hosted
// gets a page that says so instead of the bucket's bare 404.
async function olderZip(game: string, slug: string, version: string): Promise<string | null> {
  const { url } = zipFor(game, slug, version);
  const response = await fetch(url, { method: "HEAD", cf: { cacheTtl: 3600, cacheEverything: true } }).catch(() => null);
  return response?.ok ? url : null;
}

function missingVersion(request: Request, key: string, version: string): Response {
  const page = `/${key}/`;
  const body = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Version not hosted</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">
<h1>v${version} is not hosted</h1><p>This site only keeps the zips it uploaded itself. <a href="${page}">Go back to the mod page</a> for the newest version.</p></body>`;
  return new Response(request.method === "HEAD" ? null : body, {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

const SEVENDAYS = "7-days-to-die";
const BUNDLE_MAX_BYTES = 60_000_000;
// Public mod slugs per game, for packs and bundles.
const slugsByGame: Record<string, Set<string>> = Object.fromEntries(
  games.map((game) => [game.slug, new Set(catalogMods.filter((mod) => mod.game === game.slug).map((mod) => mod.slug))]),
);

const publicKeys = new Set(catalogMods.map((mod) => `${mod.game}/${mod.slug}`));
function describeMod(key: string) {
  const mod = catalogMods.find((entry) => `${entry.game}/${entry.slug}` === key);
  return mod ? { name: mod.name, gameName: games.find((game) => game.slug === mod.game)?.name ?? mod.game } : undefined;
}

// Home page "Popular this week" and "Rising". The hourly cron saves it in KV; until the first
// run after a deploy it is worked out on the first request.
const TRENDING_KEY = "trending";
async function refreshTrending(env: SiteEnv) {
  if (!env.DOWNLOADS_DB) return null;
  const result = await trending(env.DOWNLOADS_DB, publicKeys);
  await siteStore(env).put(TRENDING_KEY, JSON.stringify(result));
  // "Often downloaded with" on mod pages, from shared packs.
  await siteStore(env).put(RELATED_KEY, JSON.stringify(await relatedMods(env.DOWNLOADS_DB, publicKeys)));
  return result;
}
const RELATED_KEY = "related";
async function handleRelated(request: Request, env: SiteEnv, url: URL): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  const key = url.searchParams.get("mod") ?? "";
  const related = publicKeys.has(key) ? ((await siteStore(env).get<Record<string, string[]>>(RELATED_KEY, "json")) ?? {}) : {};
  return new Response(JSON.stringify({ mods: related[key] ?? [] }), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=900" },
  });
}

// Site banner from /admin, shown on every page.
async function handleBanner(request: Request, env: SiteEnv): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  const banner = liveBanner(await siteStore(env).get(BANNER_KEY, "json"));
  return new Response(JSON.stringify({ banner }), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60" },
  });
}

// Weekly summary for Azrael in Discord (Monday 00:00 UTC, or "Send one now" in /admin).
async function sendWeeklySummary(env: SiteEnv, db: D1Database): Promise<"sent" | "no-webhook" | "failed"> {
  const webhook = await siteStore(env).get(SUMMARY_WEBHOOK_KEY);
  if (!webhook) return "no-webhook";
  const [week, watch] = await Promise.all([weekGains(db, publicKeys), gameWatch(env)]);
  const votes = await patchVoteTotals(db, watch.games as Record<string, { patch: { build: string } | null }>).catch(() => ({}) as Record<string, { works: number; broke: number }>);
  const broke = Object.entries(votes)
    .filter(([, entry]) => entry.broke > 0)
    .map(([key, entry]) => ({ key, broke: entry.broke }))
    .sort((a, b) => b.broke - a.broke);
  const unchecked = Object.values(watch.mods as Record<string, string>).filter((state) => state === "unchecked").length;
  const facts = await summaryFacts(db, { week, unchecked, broke });
  const result = await deliver(env, "webhook", webhook, summaryMessage(facts, (key) => describeMod(key)?.name ?? key));
  await siteStore(env).put("summary:last", JSON.stringify({ at: new Date().toISOString(), result }));
  return result === "sent" ? "sent" : "failed";
}

// Admin backup: every table the player features keep, as one JSON file.
const EXPORT_TABLES = ["mod_reviews", "mod_requests", "mod_request_votes", "mod_follows", "follow_digest", "mod_packs", "game_builds", "mod_checks", "patch_votes", "donations"];
async function exportTables(env: SiteEnv, db: D1Database) {
  const tables: Record<string, unknown[]> = {};
  for (const table of EXPORT_TABLES) {
    try {
      tables[table] = (await db.prepare(`SELECT * FROM ${table}`).all()).results ?? [];
    } catch {
      // Not made yet: that feature has never been used.
      tables[table] = [];
    }
  }
  return { exportedAt: new Date().toISOString(), site: "azraelsmods.com", banner: await siteStore(env).get(BANNER_KEY, "json"), tables };
}
async function handleTrending(request: Request, env: SiteEnv): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  const stored = (await siteStore(env).get(TRENDING_KEY, "json")) ?? (await refreshTrending(env).catch(() => null)) ?? { updatedAt: null, popular: [], rising: [] };
  return new Response(request.method === "HEAD" ? null : JSON.stringify(stored), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=900" },
  });
}

// Game update watch: the game's current patch and whether each mod was checked on it.
async function gameWatch(env: SiteEnv) {
  const db = env.DOWNLOADS_DB;
  if (!db) return { games: {}, mods: {}, checks: {} };
  const [builds, checks, latest] = await Promise.all([gameBuilds(db), modChecks(db), currentDownloads()]);
  return { games: builds, mods: modStatuses(builds, checks, statsRoster, latest), checks };
}
// Reads every game's Steam build and remembers how the check went, for the admin Health card.
async function runBuildCheck(env: SiteEnv, db: D1Database, log?: (message: string) => void) {
  const warnings: string[] = [];
  const changed = await checkGameBuilds(db, (input, init) => fetch(input, init as RequestInit), (message) => {
    warnings.push(message);
    log?.(message);
  });
  await siteStore(env).put("watch:last", JSON.stringify({ at: new Date().toISOString(), warnings, changed: changed.length }));
  return { changed, warnings };
}

async function handleGameWatch(request: Request, env: SiteEnv): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  const { games: builds, mods } = await gameWatch(env).catch(() => ({ games: {}, mods: {} }));
  const gamesOut = Object.fromEntries(
    Object.entries(builds as Record<string, { patch: { label: string; releasedAt: string } | null }>).map(([slug, entry]) => [
      slug,
      entry.patch ? { label: entry.patch.label, releasedAt: entry.patch.releasedAt } : null,
    ]),
  );
  return new Response(request.method === "HEAD" ? null : JSON.stringify({ games: gamesOut, mods }), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" },
  });
}

// /download/<game>/bundle?mods=a,b,c[&pack=<id>]: one zip with every picked mod and a README.
// 7 Days also takes side=server|players: only the mods that side needs, as before.
async function handleBundle(request: Request, env: SiteEnv, ctx: ExecutionContext, url: URL, gameSlug: string): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  const game = games.find((entry) => entry.slug === gameSlug);
  const known = slugsByGame[gameSlug];
  if (!game || !known) return new Response("Not found", { status: 404 });
  const sevendays = gameSlug === SEVENDAYS;
  const sideParam = url.searchParams.get("side");
  const side = sevendays && sideParam ? (sideParam === "players" ? "players" : "server") : null;
  const picked = pickedSlugs(url.searchParams.get("mods"), known);
  if (picked.length === 0) return new Response("Pick at least one mod.", { status: 400 });
  const latest = await currentDownloads();
  const rows = picked.map((slug) => {
    const mod = catalogMods.find((entry) => entry.game === gameSlug && entry.slug === slug) as unknown as ModEntry;
    return { mod, installs: sevendays ? indexInfo(mod).installs : null, latest: latest[`${gameSlug}/${slug}`] };
  });
  const included = rows.filter((row) => row.latest && (!side || belongsOn(row.installs!, side)));
  const leftOut = rows.filter((row) => !included.includes(row)).map((row) => row.mod.name);
  if (included.length === 0) {
    return new Response(side ? `None of the picked mods go on the ${side === "server" ? "server" : "players' games"}.` : "None of the picked mods have a download yet.", { status: 400 });
  }
  const zips: Uint8Array[] = [];
  let total = 0;
  for (const row of included) {
    const response = await fetch(row.latest!.url, { cf: { cacheTtl: 3600, cacheEverything: true } });
    if (!response.ok) {
      console.warn(`[bundle] ${row.latest!.url} answered ${response.status}`);
      return new Response(`${row.mod.name} could not be fetched. Try again in a minute.`, { status: 502 });
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    total += bytes.length;
    if (total > BUNDLE_MAX_BYTES) return new Response("That bundle is too large. Pick fewer mods.", { status: 413 });
    zips.push(bytes);
  }
  const packId = url.searchParams.get("pack");
  const packUrl = packId && /^[a-z2-9]{8}$/.test(packId) ? `${url.origin}/p/${packId}` : undefined;
  const readme = side
    ? bundleReadme(
        side,
        included.map((row) => ({ name: row.mod.name, version: row.latest!.version, installs: installLabels[row.installs!] })),
        leftOut,
      )
    : packReadme(game, included.map((row) => ({ name: row.mod.name, version: row.latest!.version })), packUrl);
  let body: Uint8Array;
  try {
    body = mergeZips(zips, [{ name: "README-azraels-mods.txt", text: readme }]);
  } catch (error) {
    console.warn(`[bundle] merge failed: ${error}`);
    return new Response("The bundle could not be built. Download the mods one at a time for now.", { status: 500 });
  }
  const db = env.DOWNLOADS_DB;
  if (db && !isBot(request.headers.get("user-agent"))) {
    ctx.waitUntil(
      Promise.all(included.map((row) => recordDownload(db, `${gameSlug}/${row.mod.slug}`, row.latest!.version))).catch((error) =>
        console.warn(`[downloads] bundle count failed: ${error}`),
      ),
    );
    // A shared pack's download keeps it from being cleaned up for another six months.
    if (packId && packUrl) ctx.waitUntil(touchPack(db, packId).catch((error) => console.warn(`[packs] touch failed: ${error}`)));
  }
  const file = side ? `azraels-7d2d-${side}-bundle.zip` : `azraels-${gameSlug}-pack${packId && packUrl ? `-${packId}` : ""}.zip`;
  return new Response(body, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${file}"`,
      "content-length": String(body.length),
      "cache-control": "no-store",
    },
  });
}

async function handleDownloadRedirect(request: Request, env: SiteEnv, ctx: ExecutionContext, pathname: string): Promise<Response> {
  const parsed = parseDownloadPath(pathname);
  if (!parsed) return new Response("Not found", { status: 404 });
  const { key, version: pinned } = parsed;
  // A deprecated mod's download goes to the newest download of the mod that replaced it
  // (a pinned old version too: the old mod's zips are no longer offered).
  const replacement = modRedirects[key];
  if (replacement) return Response.redirect(new URL(`/download/${replacement}`, request.url).href, 301);
  if (RETIRED_PAGES.has(key)) return Response.redirect(new URL(`/${key}/`, request.url).href, 301);
  if (NOT_READY.has(key)) return Response.redirect(new URL("/not-ready", request.url).href, 302);
  const latest = (await currentDownloads())[key];
  if (!latest) return new Response("Not found", { status: 404 });
  let location = latest.url;
  let version = latest.version;
  if (pinned && compareVersions(pinned, latest.version) !== 0) {
    const [game, slug] = key.split("/");
    const older = compareVersions(pinned, latest.version) < 0 ? await olderZip(game, slug, pinned) : null;
    if (!older) return missingVersion(request, key, pinned);
    location = older;
    version = pinned;
  }
  const db = env.DOWNLOADS_DB;
  if (db && request.method === "GET" && !isBot(request.headers.get("user-agent"))) {
    // The redirect does not wait for the write.
    ctx.waitUntil(recordDownload(db, key, version).catch((error) => console.warn(`[downloads] count failed for ${key}: ${error}`)));
  }
  // no-store: a cached redirect would skip the Worker and the click would not be counted.
  return new Response(null, {
    status: 302,
    headers: { location, "cache-control": "no-store" },
  });
}

// /download/tools/<slug>[/exe|/zip]: the newest GitHub release of a desktop app.
// When GitHub can't be read or the file is missing, the releases page is the fallback.
async function handleToolDownload(request: Request, env: SiteEnv, ctx: ExecutionContext, pathname: string): Promise<Response> {
  const parsed = parseToolPath(pathname);
  if (!parsed) return new Response("Not found", { status: 404 });
  const { tool, variant } = parsed;
  const release = await fetchLatestRelease(tool, (input, init) => fetch(input, init as RequestInit));
  const file = release?.files[variant];
  if (!release || !file) {
    return new Response(null, { status: 302, headers: { location: releasesPage(tool), "cache-control": "no-store" } });
  }
  const db = env.DOWNLOADS_DB;
  if (db && request.method === "GET" && !isBot(request.headers.get("user-agent"))) {
    const key = `tools/${tool.slug}`;
    ctx.waitUntil(recordDownload(db, key, release.version).catch((error) => console.warn(`[downloads] count failed for ${key}: ${error}`)));
  }
  return new Response(null, { status: 302, headers: { location: file.url, "cache-control": "no-store" } });
}

// Ko-fi posts every payment here (Ko-fi settings > API > Webhook URL).
// It retries until it gets a 200, so a repeat of the same transaction is answered 200 too.
async function handleKofi(request: Request, env: SiteEnv): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
  const rawBody = await request.text();
  const parsed = parseKofi(rawBody);
  if (!parsed) return new Response("Not a Ko-fi payment", { status: 400 });
  if (!(await tokenMatches(parsed.token, env.KOFI_VERIFICATION_TOKEN))) {
    console.log(JSON.stringify({ event: "kofi", result: "denied" }));
    return new Response("Verification token not accepted", { status: 401 });
  }
  // A payment for a print shop order pays the order and stays off the Supporters page.
  if (env.PRINTS) {
    const shop = await applyKofiPayment(env.PRINTS, kofiPayload(rawBody));
    if (shop.matched) {
      console.log(JSON.stringify({ event: "kofi", result: "shop-order", order: shop.order.number, paid: shop.paid, repeat: shop.repeat }));
      if (!shop.repeat && env.PRINTS_ORDER_WEBHOOK) {
        await fetch(env.PRINTS_ORDER_WEBHOOK, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(kofiWebhookBody(shop, shop.shopName ?? "Azrael's Prints")),
        }).catch(() => {});
      }
      return new Response("ok");
    }
  }
  if (!env.DOWNLOADS_DB) return new Response("No database", { status: 503 });
  const added = await recordDonation(env.DOWNLOADS_DB, parsed.donation);
  console.log(JSON.stringify({ event: "kofi", result: added ? "saved" : "repeat", type: parsed.donation.type, public: parsed.donation.isPublic }));
  return new Response("ok");
}

async function handleDonors(request: Request, env: SiteEnv): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const body = JSON.stringify(env.DOWNLOADS_DB ? await publicDonors(env.DOWNLOADS_DB) : { supporters: [], anonymous: 0, total: 0 });
  return new Response(request.method === "HEAD" ? null : body, {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" },
  });
}

// /api/trends?mod=<game>/<mod>: the last 30 days of downloads for the chart on a mod page.
async function handleTrends(request: Request, env: SiteEnv, url: URL): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const key = url.searchParams.get("mod") ?? "";
  if (!catalogMods.some((mod) => `${mod.game}/${mod.slug}` === key)) return new Response("Not found", { status: 404 });
  const empty = { days: [], site: [], store: [], total: [] };
  const trend = env.DOWNLOADS_DB ? await modTrend(env.DOWNLOADS_DB, key).catch(() => empty) : empty;
  return new Response(request.method === "HEAD" ? null : JSON.stringify(trend), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=3600" },
  });
}

function adminJson(status: number, payload: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

// The session cookie is SameSite=Strict; checking Origin on writes is a second guard against CSRF.
function sameOrigin(request: Request, url: URL): boolean {
  return request.method === "GET" || request.headers.get("origin") === url.origin;
}

async function signedIn(request: Request, env: SiteEnv): Promise<boolean> {
  if (await adminAuthorized(request, env.ADMIN_TOKEN)) return true;
  const token = sessionToken(request);
  return !!token && !!env.DOWNLOADS_DB && (await sessionValid(env.DOWNLOADS_DB, token));
}

async function startSession(request: Request, db: D1Database, method: "password" | "passkey", label?: string): Promise<Response> {
  const country = (request as Request & { cf?: { country?: string } }).cf?.country ?? null;
  const token = await createSession(db, method, { label, userAgent: request.headers.get("user-agent"), country });
  console.log(JSON.stringify({ event: "admin", result: "signed-in", method }));
  return adminJson(200, { signedIn: true }, { "set-cookie": sessionCookie(token) });
}

type AdminRoute = (request: Request, env: SiteEnv, url: URL, db: D1Database | undefined) => Promise<Response>;

const needsDb = () => adminJson(503, { error: "Passkeys need the D1 database binding." });

// Routes anyone can call: they are how you sign in.
const publicAdminRoutes: Record<string, AdminRoute> = {
  "GET /api/admin/session": async (request, env, _url, db) => {
    const passkeys = db ? (await listPasskeys(db)).length : 0;
    return adminJson(200, {
      signedIn: await signedIn(request, env),
      password: !!env.ADMIN_TOKEN && !!db,
      passkeys: passkeys > 0,
    });
  },
  "POST /api/admin/login": async (request, env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ password?: string }>(request);
    if (!(await passwordMatches(String(body?.password ?? ""), env.ADMIN_TOKEN))) {
      console.log(JSON.stringify({ event: "admin", result: "denied", method: "password" }));
      return adminJson(401, { error: "The password was not accepted." });
    }
    return startSession(request, db, "password");
  },
  "POST /api/admin/passkey/login-options": async (_request, _env, url, db) => {
    if (!db) return needsDb();
    return adminJson(200, await authenticationOptions(db, url));
  },
  "POST /api/admin/passkey/login": async (request, _env, url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ response?: Parameters<typeof verifyPasskey>[2] }>(request);
    let passkey: string | null = null;
    try {
      passkey = body?.response ? await verifyPasskey(db, url, body.response) : null;
    } catch (error) {
      console.log(JSON.stringify({ event: "admin", result: "passkey-error", error: String(error) }));
    }
    if (passkey === null) {
      console.log(JSON.stringify({ event: "admin", result: "denied", method: "passkey" }));
      return adminJson(401, { error: "That passkey was not accepted." });
    }
    return startSession(request, db, "passkey", passkey);
  },
  "POST /api/admin/logout": async (request, _env, _url, db) => {
    const token = sessionToken(request);
    if (token && db) await endSession(db, token);
    return adminJson(200, { signedIn: false }, { "set-cookie": clearedSessionCookie() });
  },
};

// Routes behind sign-in.
const privateAdminRoutes: Record<string, AdminRoute> = {
  "GET /api/admin/stats": async (_request, env) => adminJson(200, await statsWithSite(env, await readStats(env))),
  "POST /api/admin/refresh": async (_request, env) => adminJson(200, await statsWithSite(env, await refreshStats(env, "manual"))),
  "GET /api/admin/passkeys": async (_request, _env, _url, db) => (db ? adminJson(200, { passkeys: await listPasskeys(db) }) : needsDb()),
  // The route's url is ADMIN_ORIGIN when set, so the query is read from the request itself.
  "GET /api/admin/history": async (request, _env, _url, db) =>
    db ? adminJson(200, await downloadHistory(db, Number(new URL(request.url).searchParams.get("days") ?? 30))) : needsDb(),
  // ?tz= is the browser's time zone, so a day runs from the admin's own midnight.
  "GET /api/admin/daily": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const params = new URL(request.url).searchParams;
    return adminJson(
      200,
      await dailyGains(db, {
        days: Number(params.get("days") ?? 14),
        timeZone: params.get("tz") ?? "UTC",
        utcHistory: (days) => downloadHistory(db, days),
      }),
    );
  },
  "GET /api/admin/site-downloads": async (_request, _env, _url, db) => (db ? adminJson(200, { rows: await siteDownloadLog(db) }) : needsDb()),
  "GET /api/admin/releases": async () => {
    const files = await fetchManifestFiles((input, init) => fetch(input, init));
    return adminJson(200, { manifest: files !== null, mods: releaseStatus(catalogMods, files) });
  },
  "GET /api/admin/overview": async (_request, env, _url, db) => {
    const [sessions, log, tools] = await Promise.all([
      db ? activeSessions(db) : null,
      db ? siteDownloadLog(db).catch(() => null) : null,
      // Same edge-cached GitHub reads the tool download buttons use.
      Promise.all(
        TOOLS.map(async (tool) => {
          const [release, github] = await Promise.all([
            fetchLatestRelease(tool, (input, init) => fetch(input, init)),
            fetchGithubDownloads(tool, (input, init) => fetch(input, init)),
          ]);
          return { slug: tool.slug, release, github };
        }),
      ),
    ]);
    for (const entry of tools) {
      const tool = TOOLS.find((item) => item.slug === entry.slug);
      Object.assign(entry, { site: tool ? siteVersions(tool, log) : null });
    }
    // What is waiting on the admin, and how the hourly jobs last went.
    const [requests, notes, watch, watchLast, followLast, trendingNow] = await Promise.all([
      db ? listRequests(db).catch(() => []) : [],
      db ? listNotes(db).catch(() => []) : [],
      gameWatch(env).catch(() => ({ games: {}, mods: {} as Record<string, string> })),
      siteStore(env).get("watch:last", "json"),
      siteStore(env).get("follow:last", "json"),
      siteStore(env).get<{ updatedAt?: string }>(TRENDING_KEY, "json"),
    ]);
    const unchecked: Record<string, number> = {};
    for (const [key, state] of Object.entries(watch.mods as Record<string, string>)) {
      if (state === "unchecked") unchecked[key.split("/")[0]] = (unchecked[key.split("/")[0]] ?? 0) + 1;
    }
    // Mods players say broke on the current patch and Azrael hasn't confirmed since.
    const votes = db ? await patchVoteTotals(db, watch.games as Record<string, { patch: { build: string } | null }>).catch(() => ({}) as Record<string, { broke: number }>) : {};
    const broke = Object.entries(votes as Record<string, { broke: number }>)
      .filter(([key, entry]) => entry.broke > 0 && (watch.mods as Record<string, string>)[key] !== "ok")
      .map(([key, entry]) => ({ key, broke: entry.broke }));
    return adminJson(200, {
      sessions,
      password: !!env.ADMIN_TOKEN,
      database: !!db,
      nexusKey: !!env.NEXUSMODS_API_KEY,
      turnstile: !!env.TURNSTILE_SECRET,
      ai: !!env.AI,
      discordBot: !!env.DISCORD_BOT_TOKEN,
      tools,
      todo: {
        requests: requests.filter((entry: { status: string }) => entry.status === "pending").length,
        notes: notes.filter((entry: { status: string }) => entry.status === "pending").length,
        unchecked,
        broke,
      },
      jobs: { watch: watchLast, follow: followLast, trending: trendingNow?.updatedAt ?? null, summary: await siteStore(env).get("summary:last", "json"), limit: await siteStore(env).get("limit:last", "json").catch(() => null) },
    });
  },
  "GET /api/admin/donors": async (_request, env, _url, db) =>
    db ? adminJson(200, { donors: await listDonations(db), kofiToken: !!env.KOFI_VERIFICATION_TOKEN }) : needsDb(),
  "POST /api/admin/donors": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const donation = manualDonation((await readJson<Record<string, unknown>>(request)) ?? {});
    if (!donation) return adminJson(400, { error: "Give the supporter a name." });
    await recordDonation(db, donation);
    return adminJson(200, { added: donation.id });
  },
  "POST /api/admin/donors/hide": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string; hidden?: boolean }>(request);
    const changed = await hideDonation(db, String(body?.id ?? ""), body?.hidden !== false);
    return changed ? adminJson(200, { hidden: body?.hidden !== false }) : adminJson(404, { error: "That entry no longer exists." });
  },
  "POST /api/admin/donors/delete": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string }>(request);
    return (await deleteManual(db, String(body?.id ?? "")))
      ? adminJson(200, { removed: true })
      : adminJson(404, { error: "Only entries added by hand can be deleted. Hide Ko-fi ones instead." });
  },
  "GET /api/admin/requests": async (_request, _env, _url, db) => (db ? adminJson(200, { requests: await listRequests(db) }) : needsDb()),
  "POST /api/admin/requests": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string; status?: string; note?: string }>(request);
    return (await updateRequest(db, String(body?.id ?? ""), { status: String(body?.status ?? ""), note: body?.note }))
      ? adminJson(200, { saved: true })
      : adminJson(404, { error: "That request no longer exists." });
  },
  "POST /api/admin/requests/delete": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string }>(request);
    return (await deleteRequest(db, String(body?.id ?? ""))) ? adminJson(200, { removed: true }) : adminJson(404, { error: "That request no longer exists." });
  },
  // Players tab: review notes to approve, game patches and mod checks, followers and packs.
  "GET /api/admin/players": async (_request, env, _url, db) => {
    if (!db) return needsDb();
    const [notes, totals, follows, packs, watch, followers] = await Promise.all([
      listNotes(db),
      reviewTotals(db),
      followCounts(db),
      topPacks(db),
      gameWatch(env),
      listFollowers(db),
    ]);
    const votes = await patchVoteTotals(db, watch.games as Record<string, { patch: { build: string } | null }>).catch(() => ({}));
    return adminJson(200, { notes, totals, follows, packs, watch, votes, followers, discordDm: !!env.DISCORD_BOT_TOKEN });
  },
  "POST /api/admin/packs/delete": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string }>(request);
    return (await deletePack(db, String(body?.id ?? ""))) ? adminJson(200, { removed: true }) : adminJson(404, { error: "That pack no longer exists." });
  },
  // Sends one test message to a follower, to check its webhook or DM still works.
  "POST /api/admin/followers/test": async (request, env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string }>(request);
    const id = String(body?.id ?? "");
    const found = /^[0-9a-f]{32}$/.test(id) ? await followsFor(db, id) : null;
    if (!found) return adminJson(404, { error: "That follower no longer exists." });
    const result = await deliver(env, found.kind, found.target, {
      username: "Azrael's Mods",
      allowed_mentions: { parse: [] },
      content: "Test message from Azrael's Mods: update pings reach this channel.",
    });
    return result === "sent"
      ? adminJson(200, { sent: true })
      : adminJson(502, { error: result === "gone" ? "Discord says this webhook or DM no longer works. Remove it." : "Discord didn't answer. Try again in a minute." });
  },
  // { id } stops a follower everywhere; { id, mod } stops just that mod.
  "POST /api/admin/followers/remove": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string; mod?: string }>(request);
    const id = String(body?.id ?? "");
    if (!/^[0-9a-f]{32}$/.test(id)) return adminJson(400, { error: "That follower no longer exists." });
    const removed = await removeFollower(db, id, body?.mod ? String(body.mod) : undefined);
    if (!removed) return adminJson(404, { error: "That follower no longer exists." });
    console.log(JSON.stringify({ event: "admin", result: "follower-removed", rows: removed }));
    return adminJson(200, { removed });
  },
  "POST /api/admin/reviews": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string; status?: string }>(request);
    return (await setNoteStatus(db, String(body?.id ?? ""), String(body?.status ?? "")))
      ? adminJson(200, { saved: true })
      : adminJson(404, { error: "That review no longer exists." });
  },
  "POST /api/admin/reviews/reply": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string; reply?: string }>(request);
    return (await setReply(db, String(body?.id ?? ""), String(body?.reply ?? "")))
      ? adminJson(200, { saved: true })
      : adminJson(404, { error: "That review no longer exists." });
  },
  "GET /api/admin/banner": async (_request, env) => adminJson(200, { banner: await siteStore(env).get(BANNER_KEY, "json") }),
  "POST /api/admin/banner": async (request, env) => {
    const body = await readJson<Record<string, unknown>>(request);
    if (body?.clear) {
      await siteStore(env).delete(BANNER_KEY);
      return adminJson(200, { banner: null });
    }
    const cleaned = cleanBanner(body);
    if ("error" in cleaned) return adminJson(400, { error: cleaned.error });
    await siteStore(env).put(BANNER_KEY, JSON.stringify(cleaned.banner));
    return adminJson(200, { banner: cleaned.banner });
  },
  "GET /api/admin/summary": async (_request, env) => {
    const webhook = await siteStore(env).get(SUMMARY_WEBHOOK_KEY);
    const id = webhook?.match(/webhooks\/(\d+)\//)?.[1] ?? "";
    return adminJson(200, { webhook: webhook ? `Webhook …${id.slice(-6)}` : null, last: await siteStore(env).get("summary:last", "json") });
  },
  "POST /api/admin/summary": async (request, env, _url, db) => {
    const body = await readJson<{ webhook?: string; remove?: boolean; send?: boolean }>(request);
    if (body?.remove) {
      await siteStore(env).delete(SUMMARY_WEBHOOK_KEY);
      return adminJson(200, { saved: true });
    }
    if (body?.webhook !== undefined) {
      const webhook = cleanWebhook(body.webhook);
      if (!webhook) return adminJson(400, { error: "That isn't a Discord webhook link. It starts with https://discord.com/api/webhooks/" });
      await siteStore(env).put(SUMMARY_WEBHOOK_KEY, webhook);
    }
    if (body?.send) {
      if (!db) return needsDb();
      const result = await sendWeeklySummary(env, db);
      if (result === "no-webhook") return adminJson(400, { error: "Save a webhook first." });
      if (result === "failed") return adminJson(502, { error: "Discord didn't take the message. Check the webhook." });
    }
    return adminJson(200, { saved: true });
  },
  "GET /api/admin/export": async (_request, env, _url, db) => {
    if (!db) return needsDb();
    const day = new Date().toISOString().slice(0, 10);
    return adminJson(200, await exportTables(env, db), { "content-disposition": `attachment; filename="azraels-mods-backup-${day}.json"` });
  },
  "POST /api/admin/reviews/delete": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ id?: string }>(request);
    return (await deleteReview(db, String(body?.id ?? ""))) ? adminJson(200, { removed: true }) : adminJson(404, { error: "That review no longer exists." });
  },
  // { keys: ["game/mod"] } or { game } for every mod of that game.
  "POST /api/admin/watch/confirm": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ keys?: string[]; game?: string }>(request);
    const keys = body?.game
      ? statsRoster.filter((mod) => mod.game === body.game).map((mod) => mod.key)
      : (Array.isArray(body?.keys) ? body.keys : []).map(String).filter((key) => publicKeys.has(key));
    return adminJson(200, { confirmed: await confirmMods(db, keys) });
  },
  "POST /api/admin/watch/unconfirm": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ key?: string }>(request);
    return adminJson(200, { removed: await unconfirmMod(db, String(body?.key ?? "")) });
  },
  "POST /api/admin/watch/build": async (request, _env, _url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ game?: string; build?: string; minor?: boolean; label?: string }>(request);
    return (await updateBuild(db, String(body?.game ?? ""), String(body?.build ?? ""), { minor: body?.minor, label: body?.label }))
      ? adminJson(200, { saved: true })
      : adminJson(404, { error: "That build is not saved." });
  },
  "POST /api/admin/watch/check": async (_request, _env, _url, db) => {
    if (!db) return needsDb();
    return adminJson(200, await runBuildCheck(env, db));
  },
  "GET /api/admin/sessions": async (request, _env, _url, db) =>
    db ? adminJson(200, { sessions: await listSessions(db, sessionToken(request)) }) : needsDb(),
  "POST /api/admin/sessions/clear": async (_request, _env, _url, db) => {
    if (!db) return needsDb();
    await endAllSessions(db);
    console.log(JSON.stringify({ event: "admin", result: "signed-out-everywhere" }));
    return adminJson(200, { signedIn: false }, { "set-cookie": clearedSessionCookie() });
  },
  "GET /api/admin/poi": async (_request, env) => {
    const result = await callPoi(env, (poi) => poi.status());
    return result instanceof Response ? result : adminJson(200, result.value);
  },
  // POST so it is never prefetched or cached, and the same-origin check applies.
  "POST /api/admin/poi/token": async (_request, env) => {
    const result = await callPoi(env, (poi) => poi.ingestToken());
    if (result instanceof Response) return result;
    if (!result.value) return adminJson(404, { error: "POI_INGEST_TOKEN is not set on poi.azraelsmods.com, so every report is refused." });
    console.log(JSON.stringify({ event: "admin", result: "poi-token-shown" }));
    return adminJson(200, { token: result.value });
  },
  "POST /api/admin/passkey/register-options": async (_request, _env, url, db) => {
    if (!db) return needsDb();
    return adminJson(200, await registrationOptions(db, url));
  },
  "POST /api/admin/passkey/register": async (request, _env, url, db) => {
    if (!db) return needsDb();
    const body = await readJson<{ response?: Parameters<typeof registerPasskey>[2]; name?: string }>(request);
    let passkey = null;
    try {
      passkey = body?.response ? await registerPasskey(db, url, body.response, String(body.name ?? "")) : null;
    } catch (error) {
      console.log(JSON.stringify({ event: "admin", result: "register-error", error: String(error) }));
    }
    if (!passkey) return adminJson(400, { error: "The passkey could not be saved. Try again." });
    console.log(JSON.stringify({ event: "admin", result: "passkey-added" }));
    return adminJson(200, { passkey });
  },
};

async function handleAdmin(request: Request, env: SiteEnv, url: URL): Promise<Response> {
  const db = env.DOWNLOADS_DB;
  if (!env.ADMIN_TOKEN && !db) {
    console.log(JSON.stringify({ event: "admin", result: "unconfigured" }));
    return adminJson(503, { error: "The admin page is not configured." });
  }
  if (!sameOrigin(request, url)) return adminJson(403, { error: "Cross-site request refused." });
  // Passkeys are bound to this origin.
  const site = env.ADMIN_ORIGIN ? new URL(env.ADMIN_ORIGIN) : url;

  const key = `${request.method} ${url.pathname}`;
  const publicRoute = publicAdminRoutes[key];
  if (publicRoute) return publicRoute(request, env, site, db);

  const removal = request.method === "DELETE" && url.pathname.match(/^\/api\/admin\/passkeys\/([^/]+)$/);
  const sessionRemoval = request.method === "DELETE" && url.pathname.match(/^\/api\/admin\/sessions\/([0-9a-f]{64})$/);
  const privateRoute = privateAdminRoutes[key];
  if (!privateRoute && !removal && !sessionRemoval) return adminJson(404, { error: "Not found." });
  if (!(await signedIn(request, env))) {
    console.log(JSON.stringify({ event: "admin", result: "denied", route: key }));
    return adminJson(401, { error: "Sign in again." });
  }
  if (privateRoute) return privateRoute(request, env, site, db);

  if (!db) return needsDb();
  if (sessionRemoval) {
    const id = sessionRemoval[1];
    const token = sessionToken(request);
    const mine = !!token && (await sessionId(token)) === id;
    if (!(await endSessionById(db, id))) return adminJson(404, { error: "That session already ended." });
    console.log(JSON.stringify({ event: "admin", result: "session-ended", current: mine }));
    return adminJson(200, { removed: true, signedIn: !mine }, mine ? { "set-cookie": clearedSessionCookie() } : {});
  }
  // Without a password, removing the last passkey would lock everyone out.
  if (!env.ADMIN_TOKEN && (await listPasskeys(db)).length <= 1) {
    return adminJson(409, { error: "This is the only way in. Add another passkey or set ADMIN_TOKEN first." });
  }
  const removed = await deletePasskey(db, decodeURIComponent((removal as RegExpMatchArray)[1]));
  return removed ? adminJson(200, { removed: true }) : adminJson(404, { error: "That passkey no longer exists." });
}

// When Cloudflare's daily free allowance for KV or D1 runs out, the bindings throw. Remember
// when that happened (shown under Health on /admin), at most every 10 minutes per instance.
let limitNotedAt = 0;
function noteDailyLimit(env: SiteEnv, error: unknown, where: string): boolean {
  if (!isDailyLimitError(error)) return false;
  console.error(JSON.stringify({ event: "daily-limit", where, error: String(error) }));
  const now = Date.now();
  if (now - limitNotedAt > 10 * 60_000) {
    limitNotedAt = now;
    siteStore(env)
      .put("limit:last", JSON.stringify({ at: new Date(now).toISOString(), where, error: String(error).slice(0, 300) }))
      .catch(() => undefined);
  }
  return true;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      return await route(request, env, ctx);
    } catch (error) {
      // Over the daily free limit: a clear 429 that says when it resets, not a bare error.
      if (noteDailyLimit(env, error, new URL(request.url).pathname)) return limitResponse(request);
      throw error;
    }
  },
  async scheduled(controller, env, ctx): Promise<void> {
    await runScheduled(controller, env, ctx);
  },
} satisfies ExportedHandler<SiteEnv>;

async function route(request: Request, env: SiteEnv, ctx: ExecutionContext): Promise<Response> {
  {
    const url = new URL(request.url);
    if (url.pathname === "/api/report") {
      return handleReport(request, env, catalog);
    }
    if (url.pathname === "/api/ask") {
      return handleAsk(request, env);
    }
    if (url.pathname === "/api/issues") {
      return handleIssues(request, env, catalog.mods);
    }
    if (url.pathname === "/api/stats") {
      return handleStats(request, env);
    }
    if (url.pathname === "/api/kofi") {
      return handleKofi(request, env);
    }
    if (url.pathname === "/api/donors") {
      return handleDonors(request, env);
    }
    if (url.pathname === "/api/trends") {
      return handleTrends(request, env, url);
    }
    if (url.pathname === "/api/requests" || url.pathname === "/api/requests/vote") {
      return handleRequests(request, env, url.pathname, games.map((game) => game.slug));
    }
    if (url.pathname === "/api/trending") {
      return handleTrending(request, env);
    }
    if (url.pathname === "/api/game-watch") {
      return handleGameWatch(request, env);
    }
    if (url.pathname === "/api/patch-votes") {
      return handlePatchVotes(request, env, url, publicKeys);
    }
    if (url.pathname === "/api/related") {
      return handleRelated(request, env, url);
    }
    if (url.pathname === "/api/banner") {
      return handleBanner(request, env);
    }
    if (url.pathname === "/api/follow" || url.pathname.startsWith("/api/follow/")) {
      return handleFollow(request, env, url, describeMod);
    }
    if (url.pathname === "/api/reviews" || url.pathname.startsWith("/api/reviews/")) {
      return handleReviews(request, env, url, publicKeys);
    }
    if (url.pathname === "/api/packs" || url.pathname.startsWith("/api/packs/")) {
      return handlePacks(request, env, url, slugsByGame);
    }
    // Short share links for mod packs: /p/<id> opens the pack page.
    const packLink = url.pathname.match(/^\/p\/([a-z2-9]{8})\/?$/);
    if (packLink) {
      return Response.redirect(new URL(`/pack/?id=${packLink[1]}`, request.url).href, 302);
    }
    if (url.pathname === "/api/downloads") {
      return handleDownloads(request);
    }
    if (url.pathname.startsWith("/badge/")) {
      return handleBadge(request, env, url.pathname);
    }
    const bundle = url.pathname.match(/^\/download\/([a-z0-9-]+)\/bundle\/?$/);
    if (bundle) {
      return handleBundle(request, env, ctx, url, bundle[1]);
    }
    if (url.pathname.startsWith("/download/tools/")) {
      return handleToolDownload(request, env, ctx, url.pathname);
    }
    if (url.pathname.startsWith("/download/")) {
      return handleDownloadRedirect(request, env, ctx, url.pathname);
    }
    if (url.pathname.startsWith("/api/admin/")) {
      return handleAdmin(request, env, url);
    }
    return env.ASSETS.fetch(request);
  }
}

async function runScheduled(controller: ScheduledController, env: SiteEnv, ctx: ExecutionContext): Promise<void> {
  {
    ctx.waitUntil(
      refreshStats(env, "scheduled")
        .then(() => refreshTrending(env))
        .then(() => undefined)
        .catch((error) => noteDailyLimit(env, error, "cron") || console.error(JSON.stringify({ event: "stats", result: "refresh-error", error: String(error) }))),
    );
    // Game update watch: a new Steam build of a game is a patch to check the mods against.
    if (env.DOWNLOADS_DB) {
      const db = env.DOWNLOADS_DB;
      ctx.waitUntil(
        runBuildCheck(env, db, (message) => console.warn(`[watch] ${message}`))
          .then(({ changed }) => {
            if (changed.length) console.log(JSON.stringify({ event: "watch", result: "new-build", games: changed.map((entry) => entry.game) }));
          })
          .catch((error) => noteDailyLimit(env, error, "cron") || console.error(JSON.stringify({ event: "watch", result: "error", error: String(error) }))),
      );
      // Mondays at the midnight UTC run: weekly digests to followers who picked them, and
      // Azrael's weekly summary.
      const at = new Date(controller.scheduledTime);
      if (at.getUTCDay() === 1 && at.getUTCHours() === 0) {
        ctx.waitUntil(
          sendDigests(env, describeMod).catch((error) => noteDailyLimit(env, error, "cron") || console.error(JSON.stringify({ event: "follow", result: "digest-error", error: String(error) }))),
        );
        ctx.waitUntil(
          sendWeeklySummary(env, db).catch((error) => noteDailyLimit(env, error, "cron") || console.error(JSON.stringify({ event: "summary", result: "error", error: String(error) }))),
        );
      }
      // Once a day, at the midnight UTC run: shared packs nobody downloaded for six months are deleted.
      if (new Date(controller.scheduledTime).getUTCHours() === 0) ctx.waitUntil(
        prunePacks(db)
          .then((removed) => {
            if (removed) console.log(JSON.stringify({ event: "packs", result: "pruned", removed }));
          })
          .catch((error) => noteDailyLimit(env, error, "cron") || console.error(JSON.stringify({ event: "packs", result: "prune-error", error: String(error) }))),
      );
    }
    // Follow pings for every mod whose live version went up since the last hour.
    ctx.waitUntil(
      currentDownloads()
        .then((latest) => notifyFollowers(env, latest, describeMod, compareVersions))
        .then(async ({ sent }) => {
          const before = await siteStore(env).get<{ lastSentAt?: string; lastSent?: number }>("follow:last", "json");
          const now = new Date().toISOString();
          await siteStore(env).put("follow:last", JSON.stringify({ at: now, lastSentAt: sent ? now : (before?.lastSentAt ?? null), lastSent: sent || (before?.lastSent ?? 0) }));
        })
        .catch((error) => noteDailyLimit(env, error, "cron") || console.error(JSON.stringify({ event: "follow", result: "error", error: String(error) }))),
    );
    // Re-embeds the Ask the mods text after a deploy changed it (nothing to do otherwise).
    ctx.waitUntil(
      ensureAskIndex(env, "https://azraelsmods.com").catch((error) =>
        noteDailyLimit(env, error, "cron") || console.error(JSON.stringify({ event: "ask", result: "index-error", error: String(error) })),
      ),
    );
  }
}
