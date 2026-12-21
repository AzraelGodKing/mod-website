// "Follow on Discord": a ping when a mod a player follows gets a new version.
//
// Two ways, both Discord:
// - Webhook: a channel in the player's own server (Server Settings > Integrations > Webhooks).
//   The site posts a "now following" message straight away, which proves the webhook works.
// - Direct message from the site's bot, when DISCORD_BOT_TOKEN is set. The player gives their
//   Discord user id; the bot sends a confirm link first, so nobody can sign up someone else.
//   Discord only lets a bot DM people who share a server with it (DISCORD_INVITE links there).
//
// The hourly cron compares the live download versions with the ones it saw last hour
// (KV follow:seen) and sends one message per follower per new version. Every message carries
// a link that stops all of that follower's pings.
//
// A follower can pick a weekly digest instead: its updates wait in follow_digest and go out as
// one message on the Monday 00:00 UTC run (sendDigests).

import { hostnameSet, readLimited, turnstileCheck } from "../report/handle.mjs";
import { siteStore } from "../store/site-store.mjs";

const SITE = "https://azraelsmods.com";
const DISCORD_API = "https://discord.com/api/v10";
// Enough for every mod on the site.
const MAX_MODS = 200;
const BODY_MAX = 8192;
const SEEN_KEY = "follow:seen";
// A run sends at most this many messages; the rest wait for the next hour.
const SENDS_PER_RUN = 200;

const SCHEMA = `CREATE TABLE IF NOT EXISTS mod_follows (
  kind TEXT NOT NULL,
  target TEXT NOT NULL,
  mod_key TEXT NOT NULL,
  token TEXT NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_version TEXT,
  digest INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, target, mod_key)
)`;

const DIGEST_SCHEMA = `CREATE TABLE IF NOT EXISTS follow_digest (
  token TEXT NOT NULL,
  mod_key TEXT NOT NULL,
  version TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (token, mod_key)
)`;

/** @type {WeakMap<object, Promise<unknown>>} */
const ready = new WeakMap();
function ensureTable(db) {
  let promise = ready.get(db);
  if (!promise) {
    promise = (async () => {
      await db.prepare(SCHEMA).run();
      await db.prepare(DIGEST_SCHEMA).run();
      // Follows saved before the weekly digest existed lack its column.
      const { results } = await db.prepare("PRAGMA table_info(mod_follows)").all();
      if (!(results ?? []).some((row) => String(row.name) === "digest")) {
        await db.prepare("ALTER TABLE mod_follows ADD COLUMN digest INTEGER NOT NULL DEFAULT 0").run();
      }
    })();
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

function page(status, title, text) {
  const body = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5;color-scheme:dark light">
<h1>${title}</h1><p>${text}</p><p><a href="/">Back to Azrael's Mods</a></p></body>`;
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

const WEBHOOK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/(\d{5,25})\/([\w-]{20,100})$/;

/** A Discord webhook URL in one normal form, or null. @param {unknown} value */
export function cleanWebhook(value) {
  const match = String(value ?? "").trim().replace(/\?.*$/, "").match(WEBHOOK);
  return match ? `https://discord.com/api/webhooks/${match[1]}/${match[2]}` : null;
}

/** A Discord user id (a "snowflake"), or null. @param {unknown} value */
export function cleanUserId(value) {
  const id = String(value ?? "").trim().replace(/^<@!?(\d+)>$/, "$1");
  return /^\d{17,20}$/.test(id) ? id : null;
}

const newToken = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Saves the follows. A target keeps one token for all its mods, so one link stops them all.
 * With replace, `mods` is the whole list for `game` (each game's follow page is separate), and
 * that game's mods left off it are unfollowed. Other games' follows are left alone.
 * @param {D1Database} db
 * @param {{ kind: "webhook" | "dm", target: string, mods: string[], confirmed: boolean, replace?: boolean, game?: string, digest?: boolean }} input
 */
export async function addFollows(db, input, now = new Date()) {
  await ensureTable(db);
  const existing = await db.prepare("SELECT token FROM mod_follows WHERE kind = ?1 AND target = ?2 LIMIT 1").bind(input.kind, input.target).first();
  const token = existing ? String(existing.token) : newToken();
  const mods = input.mods.slice(0, MAX_MODS);
  if (!mods.length && !input.replace) return { token, added: 0 };
  await db.batch([
    ...mods.map((key) =>
      db
        .prepare(
          `INSERT INTO mod_follows (kind, target, mod_key, token, confirmed, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
           ON CONFLICT (kind, target, mod_key) DO UPDATE SET confirmed = MAX(confirmed, excluded.confirmed)`,
        )
        .bind(input.kind, input.target, key, token, input.confirmed ? 1 : 0, now.toISOString()),
    ),
    // replace: the list is the whole set, so mods left off it are unfollowed.
    ...(input.replace
      ? [
          db
            .prepare("DELETE FROM mod_follows WHERE kind = ?1 AND target = ?2 AND mod_key LIKE ?4 AND mod_key NOT IN (SELECT value FROM json_each(?3))")
            .bind(input.kind, input.target, JSON.stringify(mods), input.game ? `${input.game}/%` : "%"),
        ]
      : []),
    // How often is one choice for the whole follower, so it applies to every game's mods.
    ...(input.digest === undefined ? [] : [db.prepare("UPDATE mod_follows SET digest = ?2 WHERE token = ?1").bind(token, input.digest ? 1 : 0)]),
  ]);
  return { token, added: mods.length };
}

/**
 * The follower behind a token (from any ping's link), and what it follows.
 * @param {D1Database} db
 */
export async function followsFor(db, token) {
  await ensureTable(db);
  const { results } = await db.prepare("SELECT kind, target, mod_key, confirmed, digest FROM mod_follows WHERE token = ?1 ORDER BY mod_key").bind(token).all();
  const rows = results ?? [];
  if (!rows.length) return null;
  return {
    kind: String(rows[0].kind),
    target: String(rows[0].target),
    confirmed: rows.some((row) => Number(row.confirmed) === 1),
    digest: rows.some((row) => Number(row.digest) === 1),
    mods: rows.map((row) => String(row.mod_key)),
  };
}

/** How a follower is shown on the manage page, without the secret part of a webhook. */
export function describeTarget(kind, target) {
  if (kind === "dm") return `Direct messages to Discord user ${target}`;
  const id = target.match(/webhooks\/(\d+)\//)?.[1] ?? "";
  return `Webhook ${id ? `…${id.slice(-6)}` : ""}`.trim();
}

/** @param {D1Database} db */
export async function confirmFollows(db, token) {
  await ensureTable(db);
  const result = await db.prepare("UPDATE mod_follows SET confirmed = 1 WHERE token = ?1").bind(token).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** @param {D1Database} db */
export async function stopFollows(db, token) {
  await ensureTable(db);
  const result = await db.prepare("DELETE FROM mod_follows WHERE token = ?1").bind(token).run();
  await db.prepare("DELETE FROM follow_digest WHERE token = ?1").bind(token).run();
  return Number(result.meta?.changes ?? 0);
}

/**
 * Admin: every follower (one webhook or DM user), with what it follows. The token is the id
 * the admin page removes it by; the webhook's secret part is never sent.
 * @param {D1Database} db
 */
export async function listFollowers(db) {
  await ensureTable(db);
  const { results } = await db
    .prepare("SELECT kind, target, token, mod_key, confirmed, created_at, last_version, digest FROM mod_follows ORDER BY created_at")
    .all();
  /** @type {Map<string, any>} */
  const byToken = new Map();
  for (const row of results ?? []) {
    const token = String(row.token);
    const entry =
      byToken.get(token) ??
      byToken
        .set(token, {
          id: token,
          kind: String(row.kind),
          where: describeTarget(String(row.kind), String(row.target)),
          confirmed: false,
          since: String(row.created_at),
          pinged: false,
          digest: false,
          mods: [],
        })
        .get(token);
    entry.mods.push(String(row.mod_key));
    if (Number(row.confirmed) === 1) entry.confirmed = true;
    if (row.last_version) entry.pinged = true;
    if (Number(row.digest) === 1) entry.digest = true;
  }
  return [...byToken.values()].sort((a, b) => b.since.localeCompare(a.since));
}

/** Admin: stop one follower, or just one mod of it. @param {D1Database} db */
export async function removeFollower(db, token, modKey) {
  await ensureTable(db);
  const result = modKey
    ? await db.prepare("DELETE FROM mod_follows WHERE token = ?1 AND mod_key = ?2").bind(token, modKey).run()
    : await db.prepare("DELETE FROM mod_follows WHERE token = ?1").bind(token).run();
  return Number(result.meta?.changes ?? 0);
}

/** Admin: confirmed followers per mod, split by kind. @param {D1Database} db */
export async function followCounts(db) {
  await ensureTable(db);
  const { results } = await db
    .prepare("SELECT mod_key, kind, COUNT(*) AS n FROM mod_follows WHERE confirmed = 1 GROUP BY mod_key, kind")
    .all();
  /** @type {Record<string, { webhook: number, dm: number }>} */
  const out = {};
  for (const row of results ?? []) {
    const entry = (out[String(row.mod_key)] ??= { webhook: 0, dm: 0 });
    entry[String(row.kind) === "dm" ? "dm" : "webhook"] = Number(row.n ?? 0);
  }
  return out;
}

/**
 * Mods whose live version went up since the last look. The first look only remembers.
 * @param {Record<string, string> | null} seen
 * @param {Record<string, { version: string }>} latest
 * @param {(a: string, b: string) => number} compare
 */
export function newVersions(seen, latest, compare) {
  // The highest version seen is kept, so a moment where downloads.json can't be read (and the
  // build's older versions show) never makes the same release look new twice.
  const next = { ...(seen ?? {}) };
  const changed = [];
  for (const [key, entry] of Object.entries(latest)) {
    const before = seen?.[key];
    if (before === undefined || compare(entry.version, before) > 0) next[key] = entry.version;
    if (seen && before !== undefined && compare(entry.version, before) > 0) changed.push({ key, version: entry.version });
  }
  return { changed, next };
}

/** The Discord message for one update. */
export function updateMessage(release, token, site = SITE) {
  return {
    username: "Azrael's Mods",
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: `${release.name} ${release.version} is out`,
        url: `${site}/${release.key}/#changelog`,
        description: `A new version of ${release.name} (${release.gameName}) is up.\n[See what changed](${site}/${release.key}/#changelog) · [Pick which mods ping you](${site}/${release.key.split("/")[0]}/follow/?t=${token}) · [Stop all pings](${site}/api/follow/stop?t=${token})`,
        color: 0xc9a15b,
      },
    ],
  };
}

async function discordBot(env, path, body, fetchImpl) {
  return fetchImpl(`${DISCORD_API}${path}`, {
    method: "POST",
    headers: { authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
}

/** Sends one message to a follower. "gone" means the webhook or DM no longer works. */
export async function deliver(env, kind, target, message, fetchImpl = fetch) {
  try {
    if (kind === "webhook") {
      const response = await fetchImpl(`${target}?wait=false`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return "sent";
      return response.status === 404 || response.status === 401 || response.status === 403 ? "gone" : "failed";
    }
    if (!env.DISCORD_BOT_TOKEN) return "failed";
    const channel = await discordBot(env, "/users/@me/channels", { recipient_id: target }, fetchImpl);
    if (!channel.ok) return channel.status === 400 || channel.status === 403 || channel.status === 404 ? "gone" : "failed";
    const { id } = await channel.json();
    const { username: _name, ...dm } = message;
    const sent = await discordBot(env, `/channels/${id}/messages`, dm, fetchImpl);
    // 50007: the person turned off DMs or left every shared server.
    if (sent.ok) return "sent";
    return sent.status === 403 ? "gone" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * The hourly step: finds new versions and pings their followers.
 * @param {{ DOWNLOADS_DB?: D1Database, STATS?: KVNamespace, DISCORD_BOT_TOKEN?: string }} env
 * @param {Record<string, { version: string }>} latest
 * @param {(key: string) => { name: string, gameName: string } | undefined} describe
 * @param {(a: string, b: string) => number} compare
 */
export async function notifyFollowers(env, latest, describe, compare, fetchImpl = fetch, site = SITE) {
  const db = env.DOWNLOADS_DB;
  if (!db) return { sent: 0 };
  const seen = await siteStore(env).get(SEEN_KEY, "json");
  const { changed, next } = newVersions(seen, latest, compare);
  let sent = 0;
  let pending = false;
  if (changed.length) {
    await ensureTable(db);
    for (const { key, version } of changed) {
      const info = describe(key);
      if (!info) continue;
      const { results } = await db
        .prepare("SELECT kind, target, token, digest FROM mod_follows WHERE mod_key = ?1 AND confirmed = 1 AND (last_version IS NULL OR last_version != ?2)")
        .bind(key, version)
        .all();
      for (const row of results ?? []) {
        if (Number(row.digest) === 1) {
          // Weekly digest: keep the newest version for Monday's message.
          await db.batch([
            db
              .prepare("INSERT INTO follow_digest (token, mod_key, version, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (token, mod_key) DO UPDATE SET version = excluded.version, at = excluded.at")
              .bind(String(row.token), key, version, new Date().toISOString()),
            db.prepare("UPDATE mod_follows SET last_version = ?3 WHERE token = ?1 AND mod_key = ?2").bind(String(row.token), key, version),
          ]);
          continue;
        }
        if (sent >= SENDS_PER_RUN) {
          pending = true;
          break;
        }
        const kind = String(row.kind);
        const target = String(row.target);
        const result = await deliver(env, kind, target, updateMessage({ key, version, ...info }, String(row.token), site), fetchImpl);
        sent += 1;
        if (result === "gone") await db.prepare("DELETE FROM mod_follows WHERE kind = ?1 AND target = ?2").bind(kind, target).run();
        else if (result === "sent")
          await db.prepare("UPDATE mod_follows SET last_version = ?4 WHERE kind = ?1 AND target = ?2 AND mod_key = ?3").bind(kind, target, key, version).run();
      }
    }
  }
  // With sends left over, the old versions stay so the next run picks them up again.
  if (!pending) await siteStore(env).put(SEEN_KEY, JSON.stringify(next));
  if (changed.length) console.log(JSON.stringify({ event: "follow", result: "notified", versions: changed.length, sent }));
  return { sent };
}

/** The weekly digest message: every update a follower missed this week. */
export function digestMessage(updates, token, site = SITE) {
  const lines = updates
    .slice(0, 25)
    .map((update) => `• [${update.name} ${update.version}](${site}/${update.key}/#changelog) (${update.gameName})`);
  if (updates.length > 25) lines.push(`…and ${updates.length - 25} more.`);
  const game = updates[0]?.key.split("/")[0] ?? "";
  return {
    username: "Azrael's Mods",
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: `This week: ${updates.length} ${updates.length === 1 ? "mod update" : "mod updates"}`,
        description: `${lines.join("\n")}\n\n[Pick which mods ping you](${site}/${game}/follow/?t=${token}) · [Stop all pings](${site}/api/follow/stop?t=${token})`,
        color: 0xc9a15b,
      },
    ],
  };
}

/**
 * The Monday step: one message per weekly-digest follower with the week's updates.
 * @param {(key: string) => { name: string, gameName: string } | undefined} describe
 */
export async function sendDigests(env, describe, fetchImpl = fetch, site = SITE) {
  const db = env.DOWNLOADS_DB;
  if (!db) return { sent: 0 };
  await ensureTable(db);
  const { results } = await db
    .prepare(
      `SELECT d.token, d.mod_key, d.version, f.kind, f.target FROM follow_digest d
       JOIN mod_follows f ON f.token = d.token AND f.mod_key = d.mod_key ORDER BY d.token, d.mod_key`,
    )
    .all();
  /** @type {Map<string, { kind: string, target: string, updates: any[] }>} */
  const byToken = new Map();
  for (const row of results ?? []) {
    const info = describe(String(row.mod_key));
    if (!info) continue;
    const entry = byToken.get(String(row.token)) ?? byToken.set(String(row.token), { kind: String(row.kind), target: String(row.target), updates: [] }).get(String(row.token));
    entry.updates.push({ key: String(row.mod_key), version: String(row.version), ...info });
  }
  let sent = 0;
  for (const [token, entry] of byToken) {
    if (sent >= SENDS_PER_RUN) break;
    const result = await deliver(env, entry.kind, entry.target, digestMessage(entry.updates, token, site), fetchImpl);
    sent += 1;
    if (result === "gone") await stopFollows(db, token);
    else if (result === "sent") await db.prepare("DELETE FROM follow_digest WHERE token = ?1").bind(token).run();
  }
  // Rows whose follow was removed since have nobody to go to.
  await db.prepare("DELETE FROM follow_digest WHERE token NOT IN (SELECT token FROM mod_follows)").run();
  if (sent) console.log(JSON.stringify({ event: "follow", result: "digests", sent }));
  return { sent };
}

/**
 * GET  /api/follow/config   which ways are switched on
 * POST /api/follow          follow mods (Turnstile)
 * GET  /api/follow/confirm  the link in the bot's first DM
 * GET  /api/follow/stop     the link in every ping
 *
 * @param {Request} request
 * @param {any} env
 * @param {URL} url
 * @param {(key: string) => { name: string, gameName: string } | undefined} describe
 */
export async function handleFollow(request, env, url, describe, fetchImpl = fetch) {
  const db = env.DOWNLOADS_DB;
  const path = url.pathname.replace(/\/$/, "");
  if (path === "/api/follow/config") {
    return json(200, { webhook: !!db, dm: !!db && !!env.DISCORD_BOT_TOKEN, invite: env.DISCORD_INVITE || null });
  }
  if (!db) return json(503, { error: "Following is not set up yet." });
  if (path === "/api/follow/confirm" || path === "/api/follow/stop") {
    const token = url.searchParams.get("t") ?? "";
    if (!/^[0-9a-f]{32}$/.test(token)) return page(400, "That link is broken", "Copy the whole link from the message and try again.");
    if (path === "/api/follow/confirm") {
      return (await confirmFollows(db, token))
        ? page(200, "You're following", "The bot will message you when a new version is out. Every message has a link to stop.")
        : page(404, "Nothing to confirm", "That follow was already stopped. Follow the mod again from its page.");
    }
    const removed = await stopFollows(db, token);
    return page(200, "Pings stopped", removed ? "You won't get any more update pings from Azrael's Mods." : "There was nothing left to stop.");
  }
  if (path === "/api/follow/manage") {
    const game = url.searchParams.get("game") ?? "";
    if (request.method === "GET" || request.method === "HEAD") {
      const token = url.searchParams.get("t") ?? "";
      const found = /^[0-9a-f]{32}$/.test(token) ? await followsFor(db, token) : null;
      if (!found) return json(404, { error: "That manage link has expired. Follow again below." });
      return json(200, {
        kind: found.kind,
        where: describeTarget(found.kind, found.target),
        confirmed: found.confirmed,
        digest: found.digest,
        mods: found.mods.filter((key) => !game || key.startsWith(`${game}/`)),
        otherGames: found.mods.some((key) => game && !key.startsWith(`${game}/`)),
      });
    }
  }
  if (path !== "/api/follow" && path !== "/api/follow/manage") return json(404, { error: "Not found." });
  if (request.method !== "POST") return json(405, { error: "Use the Follow button on a mod page." });

  const hostnames = hostnameSet(env.TURNSTILE_HOSTNAMES);
  let originHost = "";
  try {
    originHost = new URL(request.headers.get("origin") ?? "").hostname;
  } catch {
    return json(403, { error: "Use the Follow button on a mod page." });
  }
  if (!hostnames.has(originHost)) return json(403, { error: "Use the Follow button on a mod page." });
  if (!env.TURNSTILE_SECRET) return json(503, { error: "Following is not set up yet." });

  const bytes = await readLimited(request, BODY_MAX);
  if (!bytes) return json(413, { error: "That is too long." });
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("shape");
  } catch {
    return json(400, { error: "Use the Follow button on a mod page." });
  }
  // Each game's follow page sends only that game's mods, and replaces that game's list.
  const game = typeof payload.game === "string" && /^[a-z0-9-]{1,40}$/.test(payload.game) ? payload.game : "";
  const mods = [...new Set((Array.isArray(payload.mods) ? payload.mods : []).map(String))]
    .filter((key) => describe(key) && (!game || key.startsWith(`${game}/`)))
    .slice(0, MAX_MODS);
  const digest = payload.digest === undefined ? undefined : payload.digest === true;
  if (path === "/api/follow/manage") {
    // The token from a ping's link proves who this is, so no Turnstile here.
    const manageToken = String(payload.t ?? "");
    const found = /^[0-9a-f]{32}$/.test(manageToken) ? await followsFor(db, manageToken) : null;
    if (!found || !game) return json(404, { error: "That manage link has expired. Follow again below." });
    await addFollows(db, { kind: found.kind, target: found.target, mods, confirmed: found.confirmed, replace: true, game, digest });
    console.log(JSON.stringify({ event: "follow", result: "managed", mods: mods.length }));
    return json(200, { ok: true, mods, message: mods.length ? `Saved. You follow ${mods.length} ${mods.length === 1 ? "mod" : "mods"} here.` : "Saved. No pings for this game any more." });
  }
  if (mods.length === 0) return json(400, { error: "Pick a mod to follow." });
  const kind = payload.kind === "dm" ? "dm" : "webhook";
  const target = kind === "dm" ? cleanUserId(payload.target) : cleanWebhook(payload.target);
  if (!target) {
    return json(400, {
      error: kind === "dm" ? "That isn't a Discord user id. It is a long number (Settings > Advanced > Developer Mode, then right-click your name > Copy User ID)." : "That isn't a Discord webhook link. It starts with https://discord.com/api/webhooks/",
    });
  }
  if (kind === "dm" && !env.DISCORD_BOT_TOKEN) return json(503, { error: "Direct messages are not switched on. Use a server webhook instead." });

  const token = payload.turnstileToken;
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return json(403, { error: "The check failed. Try again." });
  const check = await turnstileCheck(request, env, token, "follow", originHost, hostnames, fetchImpl);
  if (check !== "ok") {
    console.log(JSON.stringify({ event: "follow", result: `turnstile_${check}` }));
    return json(403, { error: "The check failed. Try again." });
  }

  const names = mods.map((key) => describe(key)?.name).filter(Boolean);
  const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
  if (kind === "webhook") {
    const saved = await addFollows(db, { kind, target, mods, confirmed: true, replace: !!game, game, digest });
    const result = await deliver(
      env,
      "webhook",
      target,
      {
        username: "Azrael's Mods",
        allowed_mentions: { parse: [] },
        content: `This channel now gets ${digest ? "a Monday summary of the week's updates to" : "a message when"} ${list}${digest ? "" : ` ${names.length === 1 ? "gets" : "get"} a new version`}. [Change which mods](${SITE}/${game || mods[0].split("/")[0]}/follow/?t=${saved.token}) · [Stop all pings](${SITE}/api/follow/stop?t=${saved.token})`,
      },
      fetchImpl,
    );
    if (result !== "sent") {
      await db.prepare("DELETE FROM mod_follows WHERE kind = 'webhook' AND target = ?1 AND last_version IS NULL AND mod_key IN (SELECT value FROM json_each(?2))").bind(target, JSON.stringify(mods)).run();
      return json(400, { error: "Discord didn't accept that webhook. Check the link, or make a new webhook and try again." });
    }
    console.log(JSON.stringify({ event: "follow", result: "webhook", mods: mods.length }));
    return json(200, { ok: true, kind, token: saved.token, message: "Done. Check the channel: a message from Azrael's Mods is there, with a link to change your picks later." });
  }
  const saved = await addFollows(db, { kind, target, mods, confirmed: false, replace: !!game, game, digest });
  const result = await deliver(
    env,
    "dm",
    target,
    {
      allowed_mentions: { parse: [] },
      content: `Someone asked for update pings about ${list} on azraelsmods.com. If that was you, confirm here: ${SITE}/api/follow/confirm?t=${saved.token}\nIf not, ignore this message.`,
    },
    fetchImpl,
  );
  if (result !== "sent") {
    await db.prepare("DELETE FROM mod_follows WHERE kind = 'dm' AND target = ?1 AND confirmed = 0").bind(target).run();
    return json(400, {
      error: "The bot couldn't message you. Join the Discord server first and allow direct messages from server members, then try again.",
      invite: env.DISCORD_INVITE || null,
    });
  }
  console.log(JSON.stringify({ event: "follow", result: "dm-sent", mods: mods.length }));
  return json(200, { ok: true, kind, message: "Check your Discord DMs and tap the confirm link." });
}

