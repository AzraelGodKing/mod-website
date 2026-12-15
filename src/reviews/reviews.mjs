// Player reviews on mod pages: a thumbs up or down and an optional short note.
//
// One review per visitor per mod (the visitor is the same salted address hash the request
// board uses, so no IP is stored). Thumbs count straight away. A note stays off the page
// until it is approved in /admin; changing the note sends it back to the queue.

import { addMissingColumns } from "../db/columns.mjs";
import { cleanField, hostnameSet, readLimited, turnstileCheck } from "../report/handle.mjs";
import { voterId } from "../requests/requests.mjs";

export const NOTE_MAX = 300;
const BODY_MAX = 4096;
// A visitor can leave this many reviews a day, across every mod.
const PER_DAY = 20;

const SCHEMA = `CREATE TABLE IF NOT EXISTS mod_reviews (
  id TEXT PRIMARY KEY,
  mod_key TEXT NOT NULL,
  voter TEXT NOT NULL,
  thumb INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'none',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reply TEXT NOT NULL DEFAULT '',
  reply_at TEXT,
  UNIQUE (mod_key, voter)
)`;
export const REPLY_MAX = 500;

// none: no note. pending: note waiting for approval. approved: note shown. hidden: note kept off.
export const NOTE_STATUSES = ["none", "pending", "approved", "hidden"];

/** @type {WeakMap<object, Promise<unknown>>} */
const ready = new WeakMap();
function ensureTable(db) {
  let promise = ready.get(db);
  if (!promise) {
    // reply: Azrael's answer from /admin, shown under an approved note.
    promise = db
      .prepare(SCHEMA)
      .run()
      .then(() => addMissingColumns(db, "mod_reviews", { reply: "TEXT NOT NULL DEFAULT ''", reply_at: "TEXT" }));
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

const newId = () => [...crypto.getRandomValues(new Uint8Array(6))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Saves or changes this visitor's review of a mod.
 * @param {D1Database} db
 * @param {{ key: string, voter: string, thumb: 1 | -1, note: string }} input
 */
export async function saveReview(db, input, now = new Date()) {
  await ensureTable(db);
  const existing = await db.prepare("SELECT id, note, status FROM mod_reviews WHERE mod_key = ?1 AND voter = ?2").bind(input.key, input.voter).first();
  const at = now.toISOString();
  if (!existing) {
    const today = await db
      .prepare("SELECT COUNT(*) AS n FROM mod_reviews WHERE voter = ?1 AND created_at >= ?2")
      .bind(input.voter, new Date(now.getTime() - 86400000).toISOString())
      .first();
    if (Number(today?.n ?? 0) >= PER_DAY) return { error: "busy" };
    const status = input.note ? "pending" : "none";
    await db
      .prepare("INSERT INTO mod_reviews (id, mod_key, voter, thumb, note, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)")
      .bind(newId(), input.key, input.voter, input.thumb, input.note, status, at)
      .run();
    return { status };
  }
  const sameNote = String(existing.note ?? "") === input.note;
  const status = !input.note ? "none" : sameNote ? String(existing.status) : "pending";
  await db
    .prepare("UPDATE mod_reviews SET thumb = ?2, note = ?3, status = ?4, updated_at = ?5 WHERE id = ?1")
    .bind(existing.id, input.thumb, input.note, status, at)
    .run();
  return { status };
}

/** Takes this visitor's review back. @param {D1Database} db */
export async function removeReview(db, key, voter) {
  await ensureTable(db);
  const result = await db.prepare("DELETE FROM mod_reviews WHERE mod_key = ?1 AND voter = ?2").bind(key, voter).run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * What a mod page shows: the counts, approved notes (newest first), and this visitor's own.
 * @param {D1Database} db
 */
export async function reviewsFor(db, key, voter) {
  await ensureTable(db);
  const [counts, notes, mine] = await db.batch([
    db.prepare("SELECT SUM(thumb = 1) AS up, SUM(thumb = -1) AS down FROM mod_reviews WHERE mod_key = ?1").bind(key),
    db.prepare("SELECT thumb, note, updated_at, reply, reply_at FROM mod_reviews WHERE mod_key = ?1 AND status = 'approved' ORDER BY updated_at DESC LIMIT 30").bind(key),
    db.prepare("SELECT thumb, note, status FROM mod_reviews WHERE mod_key = ?1 AND voter = ?2").bind(key, voter ?? ""),
  ]);
  const row = counts.results?.[0] ?? {};
  const own = mine.results?.[0];
  return {
    up: Number(row.up ?? 0),
    down: Number(row.down ?? 0),
    notes: (notes.results ?? []).map((entry) => ({
      thumb: Number(entry.thumb),
      note: String(entry.note),
      at: String(entry.updated_at),
      reply: String(entry.reply ?? "") || null,
      replyAt: entry.reply_at ? String(entry.reply_at) : null,
    })),
    mine: own ? { thumb: Number(own.thumb), note: String(own.note ?? ""), status: String(own.status) } : null,
  };
}

/** Thumbs per mod for every mod, for the catalog lists and /admin. @param {D1Database} db */
export async function reviewTotals(db) {
  await ensureTable(db);
  const { results } = await db.prepare("SELECT mod_key, SUM(thumb = 1) AS up, SUM(thumb = -1) AS down FROM mod_reviews GROUP BY mod_key").all();
  return Object.fromEntries((results ?? []).map((row) => [String(row.mod_key), { up: Number(row.up ?? 0), down: Number(row.down ?? 0) }]));
}

/** Admin: every review with a note, waiting ones first. @param {D1Database} db */
export async function listNotes(db) {
  await ensureTable(db);
  const { results } = await db
    .prepare("SELECT id, mod_key, thumb, note, status, updated_at, reply FROM mod_reviews WHERE status != 'none' ORDER BY (status = 'pending') DESC, updated_at DESC LIMIT 500")
    .all();
  return (results ?? []).map((row) => ({
    id: String(row.id),
    key: String(row.mod_key),
    thumb: Number(row.thumb),
    note: String(row.note),
    status: String(row.status),
    at: String(row.updated_at),
    reply: String(row.reply ?? ""),
  }));
}

/** Admin: Azrael's reply under a note (empty removes it). @param {D1Database} db */
export async function setReply(db, id, reply, now = new Date()) {
  await ensureTable(db);
  const text = String(reply ?? "").trim().slice(0, REPLY_MAX);
  const result = await db
    .prepare("UPDATE mod_reviews SET reply = ?2, reply_at = ?3 WHERE id = ?1 AND status != 'none'")
    .bind(id, text, text ? now.toISOString() : null)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Admin: approve or hide a note. @param {D1Database} db */
export async function setNoteStatus(db, id, status) {
  await ensureTable(db);
  if (status !== "approved" && status !== "hidden" && status !== "pending") return false;
  const result = await db.prepare("UPDATE mod_reviews SET status = ?2 WHERE id = ?1 AND status != 'none'").bind(id, status).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Admin: remove a review entirely, thumb and all. @param {D1Database} db */
export async function deleteReview(db, id) {
  await ensureTable(db);
  const result = await db.prepare("DELETE FROM mod_reviews WHERE id = ?1").bind(id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * GET  /api/reviews?mod=<game>/<mod>   counts, approved notes, and the visitor's own
 * GET  /api/reviews/totals             thumbs for every mod
 * POST /api/reviews                    { mod, thumb: 1 | -1 | 0, note, turnstileToken } (0 removes)
 *
 * @param {Request} request
 * @param {any} env
 * @param {URL} url
 * @param {Set<string>} known  public mod keys
 */
export async function handleReviews(request, env, url, known, fetchImpl = fetch) {
  const db = env.DOWNLOADS_DB;
  if (!db) return json(503, { error: "Reviews are not set up yet." });
  const voter = await voterId(request, env.TURNSTILE_SECRET ?? env.ADMIN_TOKEN ?? "azraels-mods");
  const path = url.pathname.replace(/\/$/, "");

  if (request.method === "GET" || request.method === "HEAD") {
    if (path === "/api/reviews/totals") return json(200, { mods: await reviewTotals(db) }, "public, max-age=300");
    const key = url.searchParams.get("mod") ?? "";
    if (!known.has(key)) return json(404, { error: "No such mod." });
    return json(200, await reviewsFor(db, key, voter));
  }
  if (request.method !== "POST" || path !== "/api/reviews") return json(405, { error: "Use the review box on a mod page." });

  const hostnames = hostnameSet(env.TURNSTILE_HOSTNAMES);
  let originHost = "";
  try {
    originHost = new URL(request.headers.get("origin") ?? "").hostname;
  } catch {
    return json(403, { error: "Use the review box on a mod page." });
  }
  if (!hostnames.has(originHost)) return json(403, { error: "Use the review box on a mod page." });
  const bytes = await readLimited(request, BODY_MAX);
  if (!bytes) return json(413, { error: "That note is too long." });
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("shape");
  } catch {
    return json(400, { error: "Use the review box on a mod page." });
  }
  const key = String(payload.mod ?? "");
  if (!known.has(key)) return json(404, { error: "No such mod." });
  const thumb = Number(payload.thumb);
  if (thumb === 0) {
    await removeReview(db, key, voter);
    return json(200, { ok: true, ...(await reviewsFor(db, key, voter)) });
  }
  if (thumb !== 1 && thumb !== -1) return json(400, { error: "Pick thumbs up or thumbs down." });
  const note = cleanField(payload.note ?? "", 0, NOTE_MAX);
  if (!note.ok) return json(400, { error: `Keep the note under ${NOTE_MAX} characters.` });

  if (!env.TURNSTILE_SECRET) return json(503, { error: "Reviews are not set up yet." });
  const token = payload.turnstileToken;
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return json(403, { error: "The check failed. Try again." });
  const check = await turnstileCheck(request, env, token, "review", originHost, hostnames, fetchImpl);
  if (check !== "ok") {
    console.log(JSON.stringify({ event: "review", result: `turnstile_${check}` }));
    return json(403, { error: "The check failed. Try again." });
  }
  const saved = await saveReview(db, { key, voter, thumb, note: note.value });
  if ("error" in saved) return json(429, { error: "That's a lot of reviews for one day. Try again tomorrow." });
  console.log(JSON.stringify({ event: "review", result: "saved", note: saved.status === "pending" }));
  return json(200, { ok: true, ...(await reviewsFor(db, key, voter)) });
}
