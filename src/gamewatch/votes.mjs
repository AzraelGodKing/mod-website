// "Works on this patch" votes: after a game update, players say on the mod page whether the
// mod still works for them. Votes belong to the game's current patch (its Steam build), so a
// new patch starts the count again. One vote per visitor (salted IP hash, like the request
// board) per mod per patch; voting again changes it, voting the same way twice takes it back.

import { hostnameSet, readLimited } from "../report/handle.mjs";
import { voterId } from "../requests/requests.mjs";
import { gameBuilds } from "./watch.mjs";

const SCHEMA = `CREATE TABLE IF NOT EXISTS patch_votes (
  mod_key TEXT NOT NULL,
  build TEXT NOT NULL,
  voter TEXT NOT NULL,
  works INTEGER NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (mod_key, build, voter)
)`;

/** @type {WeakMap<object, Promise<unknown>>} */
const ready = new WeakMap();
function ensureTable(db) {
  let promise = ready.get(db);
  if (!promise) {
    promise = db.prepare(SCHEMA).run();
    promise.catch(() => ready.delete(db));
    ready.set(db, promise);
  }
  return promise;
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Saves, changes or (works === null) removes one visitor's vote.
 * @param {D1Database} db
 */
export async function votePatch(db, key, build, voter, works, now = new Date()) {
  await ensureTable(db);
  if (works === null) {
    await db.prepare("DELETE FROM patch_votes WHERE mod_key = ?1 AND build = ?2 AND voter = ?3").bind(key, build, voter).run();
    return;
  }
  await db
    .prepare(
      "INSERT INTO patch_votes (mod_key, build, voter, works, at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (mod_key, build, voter) DO UPDATE SET works = excluded.works, at = excluded.at",
    )
    .bind(key, build, voter, works ? 1 : 0, now.toISOString())
    .run();
}

/** Counts for one mod on one patch, and this visitor's vote. @param {D1Database} db */
export async function patchVotes(db, key, build, voter) {
  await ensureTable(db);
  const [counts, mine] = await db.batch([
    db.prepare("SELECT SUM(works = 1) AS works, SUM(works = 0) AS broke FROM patch_votes WHERE mod_key = ?1 AND build = ?2").bind(key, build),
    db.prepare("SELECT works FROM patch_votes WHERE mod_key = ?1 AND build = ?2 AND voter = ?3").bind(key, build, voter ?? ""),
  ]);
  const row = counts.results?.[0] ?? {};
  const own = mine.results?.[0];
  return { works: Number(row.works ?? 0), broke: Number(row.broke ?? 0), mine: own ? (Number(own.works) === 1 ? "works" : "broke") : null };
}

/**
 * Admin: votes per mod on each game's current patch.
 * @param {D1Database} db
 * @param {Record<string, { patch: { build: string } | null }>} games
 */
export async function patchVoteTotals(db, games) {
  await ensureTable(db);
  /** @type {Record<string, { works: number, broke: number }>} */
  const out = {};
  for (const [game, entry] of Object.entries(games)) {
    if (!entry.patch) continue;
    const { results } = await db
      .prepare("SELECT mod_key, SUM(works = 1) AS works, SUM(works = 0) AS broke FROM patch_votes WHERE build = ?1 AND mod_key LIKE ?2 GROUP BY mod_key")
      .bind(entry.patch.build, `${game}/%`)
      .all();
    for (const row of results ?? []) out[String(row.mod_key)] = { works: Number(row.works ?? 0), broke: Number(row.broke ?? 0) };
  }
  return out;
}

/**
 * GET  /api/patch-votes?mod=<game>/<slug>   counts on the game's current patch, and your vote
 * POST /api/patch-votes  { mod, works: true | false | null }
 *
 * @param {Request} request
 * @param {any} env
 * @param {URL} url
 * @param {Set<string>} publicKeys
 */
export async function handlePatchVotes(request, env, url, publicKeys) {
  const db = env.DOWNLOADS_DB;
  if (!db) return json(503, { error: "Votes are not set up yet." });
  const salt = env.TURNSTILE_SECRET ?? env.ADMIN_TOKEN ?? "azraels-mods";
  let key = url.searchParams.get("mod") ?? "";
  /** @type {boolean | null | undefined} */
  let works;
  if (request.method === "POST") {
    const hostnames = hostnameSet(env.TURNSTILE_HOSTNAMES);
    let originHost = "";
    try {
      originHost = new URL(request.headers.get("origin") ?? "").hostname;
    } catch {
      return json(403, { error: "Vote from the mod's page." });
    }
    if (!hostnames.has(originHost)) return json(403, { error: "Vote from the mod's page." });
    const bytes = await readLimited(request, 512);
    if (!bytes) return json(413, { error: "That is too long." });
    try {
      const payload = JSON.parse(new TextDecoder().decode(bytes));
      key = String(payload?.mod ?? "");
      works = payload?.works === null ? null : payload?.works === true ? true : payload?.works === false ? false : undefined;
    } catch {
      return json(400, { error: "Vote from the mod's page." });
    }
    if (works === undefined) return json(400, { error: "Pick works or broke." });
  } else if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "Not allowed." });
  if (!publicKeys.has(key)) return json(404, { error: "No such mod." });
  const patch = (await gameBuilds(db))[key.split("/")[0]]?.patch;
  if (!patch) return json(200, { patch: null });
  const voter = await voterId(request, salt);
  if (works !== undefined) await votePatch(db, key, patch.build, voter, works);
  return json(200, { patch: { label: patch.label, releasedAt: patch.releasedAt }, ...(await patchVotes(db, key, patch.build, voter)) });
}
