// Game update watch: each mod page says whether the mod was checked on the game's current
// version, or not since the last patch.
//
// The hourly cron reads each game's public Steam build (api.steamcmd.net, which mirrors
// Steam's app info) and names it from the game's latest Steam announcement when that has a
// version number in it ("V2.4 (b7)", "1.6.4633"). A new build is a patch. A mod counts as
// checked on the current patch when Azrael confirmed it in /admin on that patch or a later
// one, or when a new version of the mod was uploaded after the patch came out. A build marked
// "minor" in /admin (a hotfix that does not touch mods) does not reset anything.

export const STEAM_APPS = { rimworld: 294100, "sun-haven": 1432860, "7-days-to-die": 251570 };

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS game_builds (
    game TEXT NOT NULL,
    build TEXT NOT NULL,
    label TEXT NOT NULL,
    released_at TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    minor INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (game, build)
  )`,
  `CREATE TABLE IF NOT EXISTS mod_checks (
    key TEXT PRIMARY KEY,
    checked_at TEXT NOT NULL
  )`,
];

/** @type {WeakMap<object, Promise<unknown>>} */
const ready = new WeakMap();
function ensureTables(db) {
  let promise = ready.get(db);
  if (!promise) {
    promise = db.batch(SCHEMA.map((sql) => db.prepare(sql)));
    promise.catch(() => ready.delete(db));
    ready.set(db, promise);
  }
  return promise;
}

/**
 * The public branch's build id and when it went out, from an api.steamcmd.net answer.
 * @param {any} body
 * @param {number} appId
 * @returns {{ build: string, releasedAt: string } | null}
 */
export function parseSteamBuild(body, appId) {
  const branch = body?.data?.[String(appId)]?.depots?.branches?.public;
  const build = branch?.buildid;
  const time = Number(branch?.timeupdated);
  if (!build || !/^\d+$/.test(String(build)) || !Number.isFinite(time) || time <= 0) return null;
  return { build: String(build), releasedAt: new Date(time * 1000).toISOString() };
}

const VERSION = /\b(?:v(?:ersion)?\s*)?(\d+\.\d+(?:\.\d+)?)(?:\s*\((b\d+)\))?/i;

/**
 * A version name for a build from the game's Steam announcements: the newest one posted
 * within three days of the build that has a version number in its title.
 * @param {any} body  ISteamNews/GetNewsForApp answer
 * @param {string} releasedAt
 * @returns {string | null}
 */
export function versionFromNews(body, releasedAt) {
  const items = Array.isArray(body?.appnews?.newsitems) ? body.appnews.newsitems : [];
  const at = Date.parse(releasedAt);
  const near = items
    .filter((item) => typeof item?.title === "string" && Math.abs(Number(item.date) * 1000 - at) <= 3 * 86400000)
    .sort((a, b) => Number(b.date) - Number(a.date));
  for (const item of near) {
    const match = item.title.match(VERSION);
    if (match) return match[2] ? `${match[1]} (${match[2]})` : match[1];
  }
  return null;
}

/** "Dec 15, 2026" */
const dayLabel = (iso) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(iso));

/**
 * Reads every game's current public build and saves any new one. Returns the games whose
 * build changed since the last check (not on the very first check of a game).
 *
 * @param {D1Database} db
 * @param {typeof fetch} fetchImpl
 * @param {(message: string) => void} [log]
 */
export async function checkGameBuilds(db, fetchImpl, log = () => {}, now = new Date()) {
  await ensureTables(db);
  const changed = [];
  for (const [game, appId] of Object.entries(STEAM_APPS)) {
    let current;
    try {
      const response = await fetchImpl(`https://api.steamcmd.net/v1/info/${appId}`, { cf: { cacheTtl: 900, cacheEverything: true } });
      current = response.ok ? parseSteamBuild(await response.json(), appId) : null;
      if (!current) log(`${game}: no build (${response.status})`);
    } catch (error) {
      log(`${game}: build check failed: ${error}`);
    }
    if (!current) continue;
    const known = await db.prepare("SELECT build FROM game_builds WHERE game = ?1 AND build = ?2").bind(game, current.build).first();
    if (known) continue;
    let label = null;
    try {
      const news = await fetchImpl(
        `https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${appId}&count=10&maxlength=1&feeds=steam_community_announcements`,
        { cf: { cacheTtl: 900, cacheEverything: true } },
      );
      if (news.ok) label = versionFromNews(await news.json(), current.releasedAt);
    } catch {
      // The build id alone is enough to flag the patch.
    }
    const first = !(await db.prepare("SELECT 1 AS x FROM game_builds WHERE game = ?1 LIMIT 1").bind(game).first());
    await db
      .prepare("INSERT OR IGNORE INTO game_builds (game, build, label, released_at, seen_at, minor) VALUES (?1, ?2, ?3, ?4, ?5, 0)")
      .bind(game, current.build, label ?? `the ${dayLabel(current.releasedAt)} update`, current.releasedAt, now.toISOString())
      .run();
    if (!first) changed.push({ game, build: current.build, label });
  }
  return changed;
}

/**
 * Each game's newest build and the patch that counts (newest build not marked minor).
 * @param {D1Database} db
 */
export async function gameBuilds(db) {
  await ensureTables(db);
  const { results } = await db.prepare("SELECT game, build, label, released_at, seen_at, minor FROM game_builds ORDER BY released_at DESC").all();
  /** @type {Record<string, { patch: any, latest: any, builds: any[] }>} */
  const games = {};
  for (const row of results ?? []) {
    const entry = {
      build: String(row.build),
      label: String(row.label),
      releasedAt: String(row.released_at),
      seenAt: String(row.seen_at),
      minor: Number(row.minor) === 1,
    };
    const game = (games[String(row.game)] ??= { patch: null, latest: entry, builds: [] });
    if (game.builds.length < 10) game.builds.push(entry);
    if (!game.patch && !entry.minor) game.patch = entry;
  }
  return games;
}

/**
 * Status of every mod: "ok" (checked on the current patch), "unchecked" (not since the
 * patch), or "unknown" (the game's version has not been read yet).
 *
 * @param {Record<string, { patch: { releasedAt: string } | null }>} games
 * @param {Record<string, string>} checks  key -> when Azrael last confirmed it
 * @param {{ key: string, game: string }[]} roster
 * @param {Record<string, { uploadedAt?: string } | undefined>} latest  live downloads
 */
export function modStatuses(games, checks, roster, latest) {
  /** @type {Record<string, "ok" | "unchecked" | "unknown">} */
  const out = {};
  for (const mod of roster) {
    const patch = games[mod.game]?.patch;
    if (!patch) {
      out[mod.key] = "unknown";
      continue;
    }
    const since = Date.parse(patch.releasedAt);
    const checked = Date.parse(checks[mod.key] ?? "");
    const uploaded = Date.parse(latest[mod.key]?.uploadedAt ?? "");
    out[mod.key] = checked >= since || uploaded >= since ? "ok" : "unchecked";
  }
  return out;
}

/** @param {D1Database} db */
export async function modChecks(db) {
  await ensureTables(db);
  const { results } = await db.prepare("SELECT key, checked_at FROM mod_checks").all();
  return Object.fromEntries((results ?? []).map((row) => [String(row.key), String(row.checked_at)]));
}

/**
 * Admin: confirm mods work on the current version. Saved as "now", so the confirmation
 * covers this patch and stays until the next one.
 * @param {D1Database} db
 * @param {string[]} keys
 */
export async function confirmMods(db, keys, now = new Date()) {
  await ensureTables(db);
  if (!keys.length) return 0;
  await db.batch(
    keys.map((key) =>
      db.prepare("INSERT INTO mod_checks (key, checked_at) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET checked_at = excluded.checked_at").bind(key, now.toISOString()),
    ),
  );
  return keys.length;
}

/** Admin: take a confirmation back. @param {D1Database} db */
export async function unconfirmMod(db, key) {
  await ensureTables(db);
  const result = await db.prepare("DELETE FROM mod_checks WHERE key = ?1").bind(key).run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * Admin: mark a build as a minor hotfix (keeps the checks of the patch before it), or not,
 * and give it a better name.
 * @param {D1Database} db
 */
export async function updateBuild(db, game, build, change) {
  await ensureTables(db);
  const label = typeof change.label === "string" ? change.label.trim().slice(0, 60) : "";
  const result = await db
    .prepare("UPDATE game_builds SET minor = COALESCE(?3, minor), label = COALESCE(NULLIF(?4, ''), label) WHERE game = ?1 AND build = ?2")
    .bind(game, build, typeof change.minor === "boolean" ? (change.minor ? 1 : 0) : null, label)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}
