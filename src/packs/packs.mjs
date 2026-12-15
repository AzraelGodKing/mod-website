// Mod packs: a player ticks mods in a game's catalog and gets a short link (/p/<id>) that
// shows the same picks to anyone, with one zip for all of them.
//
// A pack's id comes from its contents, so the same picks always give the same link and
// saving it twice does not make a second row. A visitor can save at most PER_DAY new ones a day.
// A pack nobody has downloaded for KEEP_DAYS (about six months) is deleted by the daily cleanup (midnight UTC);
// a new pack counts from the day it was made.

import { cleanField, hostnameSet, readLimited } from "../report/handle.mjs";
import { voterId } from "../requests/requests.mjs";

export const MAX_MODS = 60;
const NAME_MAX = 60;
const PER_DAY = 30;
export const KEEP_DAYS = 183;
const MIN_SHARED = 2;

const SCHEMA = `CREATE TABLE IF NOT EXISTS mod_packs (
  id TEXT PRIMARY KEY,
  game TEXT NOT NULL,
  mods TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  voter TEXT,
  created_at TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  downloads INTEGER NOT NULL DEFAULT 0,
  last_download_at TEXT
)`;

// Packs saved before downloads were tracked lack the two columns; add them once.
const UPGRADES = [
  "ALTER TABLE mod_packs ADD COLUMN downloads INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE mod_packs ADD COLUMN last_download_at TEXT",
];

/** @type {WeakMap<object, Promise<unknown>>} */
const ready = new WeakMap();
function ensureTable(db) {
  let promise = ready.get(db);
  if (!promise) {
    promise = db
      .prepare(SCHEMA)
      .run()
      .then(async () => {
        const { results } = await db.prepare("PRAGMA table_info(mod_packs)").all();
        const have = new Set((results ?? []).map((row) => String(row.name)));
        for (const sql of UPGRADES) {
          const column = sql.split(" ")[5];
          if (!have.has(column)) await db.prepare(sql).run();
        }
      });
    promise.catch(() => ready.delete(db));
    ready.set(db, promise);
  }
  return promise;
}

function json(status, payload, cache = "no-store") {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache },
  });
}

/** Eight characters from the pack's game, mods and name. */
export async function packId(game, mods, name) {
  const text = `${game}|${[...mods].sort().join(",")}|${name}`;
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return [...bytes.slice(0, 8)].map((byte) => alphabet[byte % alphabet.length]).join("");
}

/**
 * @param {D1Database} db
 * @param {{ game: string, mods: string[], name: string, voter: string }} input
 */
export async function savePack(db, input, now = new Date()) {
  await ensureTable(db);
  const id = await packId(input.game, input.mods, input.name);
  const existing = await db.prepare("SELECT id FROM mod_packs WHERE id = ?1").bind(id).first();
  if (existing) return { id };
  const today = await db
    .prepare("SELECT COUNT(*) AS n FROM mod_packs WHERE voter = ?1 AND created_at >= ?2")
    .bind(input.voter, new Date(now.getTime() - 86400000).toISOString())
    .first();
  if (Number(today?.n ?? 0) >= PER_DAY) return { error: "busy" };
  await db
    .prepare("INSERT INTO mod_packs (id, game, mods, name, voter, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(id, input.game, input.mods.join(","), input.name, input.voter, now.toISOString())
    .run();
  return { id };
}

/** @param {D1Database} db */
export async function readPack(db, id, count = false) {
  await ensureTable(db);
  const row = await db.prepare("SELECT id, game, mods, name, created_at, views, downloads, last_download_at FROM mod_packs WHERE id = ?1").bind(id).first();
  if (!row) return null;
  if (count) await db.prepare("UPDATE mod_packs SET views = views + 1 WHERE id = ?1").bind(id).run();
  return {
    id: String(row.id),
    game: String(row.game),
    mods: String(row.mods).split(",").filter(Boolean),
    name: String(row.name ?? ""),
    createdAt: String(row.created_at),
    views: Number(row.views ?? 0) + (count ? 1 : 0),
    downloads: Number(row.downloads ?? 0),
    lastDownloadAt: row.last_download_at ? String(row.last_download_at) : null,
  };
}

/** A pack's zip was downloaded: counts it and resets its six-month clock. @param {D1Database} db */
export async function touchPack(db, id, now = new Date()) {
  await ensureTable(db);
  const result = await db
    .prepare("UPDATE mod_packs SET downloads = downloads + 1, last_download_at = ?2 WHERE id = ?1")
    .bind(id, now.toISOString())
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Deletes packs with no download in KEEP_DAYS (new packs count from when they were made). @param {D1Database} db */
export async function prunePacks(db, now = new Date()) {
  await ensureTable(db);
  const cutoff = new Date(now.getTime() - KEEP_DAYS * 86400000).toISOString();
  const result = await db.prepare("DELETE FROM mod_packs WHERE COALESCE(last_download_at, created_at) < ?1").bind(cutoff).run();
  return result.meta?.changes ?? 0;
}

/** Admin: remove a shared pack (its link stops working). @param {D1Database} db */
export async function deletePack(db, id) {
  await ensureTable(db);
  const result = await db.prepare("DELETE FROM mod_packs WHERE id = ?1").bind(id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Admin: the most viewed packs. @param {D1Database} db */
export async function topPacks(db, limit = 20) {
  await ensureTable(db);
  const { results } = await db.prepare("SELECT id, game, mods, name, created_at, views, downloads, last_download_at FROM mod_packs ORDER BY views DESC, created_at DESC LIMIT ?1").bind(limit).all();
  const total = await db.prepare("SELECT COUNT(*) AS n FROM mod_packs").first();
  return {
    total: Number(total?.n ?? 0),
    packs: (results ?? []).map((row) => ({
      id: String(row.id),
      game: String(row.game),
      mods: String(row.mods).split(",").filter(Boolean).length,
      name: String(row.name ?? ""),
      createdAt: String(row.created_at),
      views: Number(row.views ?? 0),
      downloads: Number(row.downloads ?? 0),
      lastDownloadAt: row.last_download_at ? String(row.last_download_at) : null,
      deletesAt: new Date(Date.parse(String(row.last_download_at ?? row.created_at)) + KEEP_DAYS * 86400000).toISOString(),
    })),
    keepDays: KEEP_DAYS,
  };
}

/**
 * POST /api/packs           { game, mods: [slug], name } -> { id, url }
 * GET  /api/packs/<id>      the pack
 *
 * @param {Request} request
 * @param {any} env
 * @param {URL} url
 * @param {Record<string, Set<string>>} slugsByGame  public mod slugs per game
 */
export async function handlePacks(request, env, url, slugsByGame) {
  const db = env.DOWNLOADS_DB;
  if (!db) return json(503, { error: "Packs are not set up yet." });
  const match = url.pathname.match(/^\/api\/packs\/([a-z2-9]{8})\/?$/);
  if (match) {
    if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "Not allowed." });
    const pack = await readPack(db, match[1], url.searchParams.get("view") === "1");
    if (!pack) return json(404, { error: "That pack doesn't exist." });
    const known = slugsByGame[pack.game] ?? new Set();
    // Mods that left the site since the pack was made are listed as gone.
    return json(200, { ...pack, mods: pack.mods.filter((slug) => known.has(slug)), gone: pack.mods.filter((slug) => !known.has(slug)) });
  }
  if (url.pathname.replace(/\/$/, "") !== "/api/packs") return json(404, { error: "Not found." });
  if (request.method !== "POST") return json(405, { error: "Not allowed." });
  const hostnames = hostnameSet(env.TURNSTILE_HOSTNAMES);
  let originHost = "";
  try {
    originHost = new URL(request.headers.get("origin") ?? "").hostname;
  } catch {
    return json(403, { error: "Make the pack from a game's mod list." });
  }
  if (!hostnames.has(originHost)) return json(403, { error: "Make the pack from a game's mod list." });
  const bytes = await readLimited(request, 4096);
  if (!bytes) return json(413, { error: "That pack is too big." });
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("shape");
  } catch {
    return json(400, { error: "Make the pack from a game's mod list." });
  }
  const game = String(payload.game ?? "");
  const known = slugsByGame[game];
  if (!known) return json(400, { error: "Pick a game." });
  const mods = [...new Set((Array.isArray(payload.mods) ? payload.mods : []).map(String))].filter((slug) => known.has(slug));
  if (mods.length === 0) return json(400, { error: "Tick at least one mod." });
  if (mods.length > MAX_MODS) return json(400, { error: `A pack holds up to ${MAX_MODS} mods.` });
  const name = cleanField(payload.name ?? "", 0, NAME_MAX);
  if (!name.ok) return json(400, { error: `Keep the name under ${NAME_MAX} characters.` });
  const voter = await voterId(request, env.TURNSTILE_SECRET ?? env.ADMIN_TOKEN ?? "azraels-mods");
  const saved = await savePack(db, { game, mods, name: name.value, voter });
  if ("error" in saved) return json(429, { error: "That's a lot of packs for one day. Try again tomorrow." });
  return json(200, { id: saved.id, url: `${url.origin}/p/${saved.id}` });
}

/**
 * "Often downloaded with": for each mod, the mods that share the most packs with it. A pair
 * counts once per pack, plus once per download of that pack (up to 10), and needs at least
 * MIN_SHARED packs so one person's pack does not decide it.
 * @param {D1Database} db
 * @param {Set<string>} known public "<game>/<slug>" keys
 * @returns {Promise<Record<string, string[]>>}
 */
export async function relatedMods(db, known, perMod = 4) {
  await ensureTable(db);
  const { results } = await db.prepare("SELECT game, mods, downloads FROM mod_packs").all();
  /** @type {Map<string, Map<string, { packs: number, score: number }>>} */
  const pairs = new Map();
  for (const row of results ?? []) {
    const keys = [...new Set(String(row.mods).split(",").filter(Boolean).map((slug) => `${row.game}/${slug}`))].filter((key) => known.has(key));
    if (keys.length < 2 || keys.length > MAX_MODS) continue;
    const weight = 1 + Math.min(Number(row.downloads ?? 0), 10);
    for (const a of keys) {
      const mine = pairs.get(a) ?? pairs.set(a, new Map()).get(a);
      for (const b of keys) {
        if (a === b) continue;
        const entry = mine.get(b) ?? mine.set(b, { packs: 0, score: 0 }).get(b);
        entry.packs += 1;
        entry.score += weight;
      }
    }
  }
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const [key, others] of pairs) {
    const top = [...others]
      .filter(([, entry]) => entry.packs >= MIN_SHARED)
      .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]))
      .slice(0, perMod)
      .map(([other]) => other);
    if (top.length) out[key] = top;
  }
  return out;
}
