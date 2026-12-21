// status.azraelsmods.com: checks every site and download every 5 minutes (cron),
// keeps a day of history, and pings Discord when something goes down or comes back.
import { emptyState, publicStatus, runChecks } from "./checks.mjs";
import { isDailyLimitError, limitResponse } from "../../src/store/limits.mjs";

interface Env {
  ASSETS: Fetcher;
  // Old home of the state. Kept bound so the first run after the switch to D1 can copy it.
  STATUS?: KVNamespace;
  // The state lives here: a write every 5 minutes is 288 a day, over a quarter of the
  // account's free 1,000 KV writes, but nothing against D1's free 100,000.
  STATUS_DB?: D1Database;
  // Optional Discord webhook for alerts. Set with `wrangler secret put STATUS_WEBHOOK_URL`.
  STATUS_WEBHOOK_URL?: string;
}

const STATE_KEY = "state";

const SCHEMA = "CREATE TABLE IF NOT EXISTS status_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)";
let tableReady: Promise<unknown> | null = null;
function ensureTable(db: D1Database) {
  if (!tableReady) {
    tableReady = db.prepare(SCHEMA).run();
    tableReady.catch(() => (tableReady = null));
  }
  return tableReady;
}

async function readState(env: Env) {
  if (env.STATUS_DB) {
    await ensureTable(env.STATUS_DB);
    const row = await env.STATUS_DB.prepare("SELECT value FROM status_state WHERE key = ?1").bind(STATE_KEY).first<{ value: string }>();
    if (row) return JSON.parse(row.value);
    // First run on D1: carry the day of history over from KV.
    const old = env.STATUS ? await env.STATUS.get(STATE_KEY, "json").catch(() => null) : null;
    return old ?? emptyState();
  }
  return (env.STATUS ? await env.STATUS.get(STATE_KEY, "json") : null) ?? emptyState();
}

async function writeState(env: Env, state: unknown) {
  const value = JSON.stringify(state);
  if (env.STATUS_DB) {
    await ensureTable(env.STATUS_DB);
    await env.STATUS_DB.prepare(
      "INSERT INTO status_state (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
      .bind(STATE_KEY, value, new Date().toISOString())
      .run();
  } else if (env.STATUS) {
    await env.STATUS.put(STATE_KEY, value);
  }
}

async function notify(env: Env, alerts: string[]) {
  if (!env.STATUS_WEBHOOK_URL || !alerts.length) return;
  try {
    await fetch(env.STATUS_WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: "Azrael's Mods status",
        content: `${alerts.join("\n")}\n<https://status.azraelsmods.com>`,
        allowed_mentions: { parse: [] },
      }),
    });
  } catch (error) {
    console.warn(`[status] Discord alert failed: ${error}`);
  }
}

export async function check(env: Env, now = new Date()) {
  const previous = await readState(env);
  // GitHub's release API is checked every 30 minutes; the rest every run.
  const tools = now.getUTCMinutes() < 5 || (now.getUTCMinutes() >= 30 && now.getUTCMinutes() < 35);
  const { state, alerts } = await runChecks((input: string, init?: RequestInit) => fetch(input, init), previous, { now, tools });
  await writeState(env, state);
  await notify(env, alerts);
  console.log(JSON.stringify({ event: "status-check", alerts: alerts.length }));
  return state;
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/status" || url.pathname === "/status.json") {
      let state;
      try {
        state = await readState(env);
      } catch (error) {
        // Over Cloudflare's daily free limit: say so (the page shows it) instead of a bare 500.
        if (isDailyLimitError(error)) return limitResponse(request);
        throw error;
      }
      const body = JSON.stringify(publicStatus(state));
      return new Response(request.method === "HEAD" ? null : body, {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=60",
          "access-control-allow-origin": "*",
        },
      });
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(check(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
