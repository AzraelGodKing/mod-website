// Small site values (the hourly stats snapshot, trending, related mods, the banner, job
// status) kept in a D1 table instead of Workers KV.
//
// Workers KV on the free plan allows 1,000 writes a day for the whole account, and the hourly
// jobs alone used about 150 of them; with the status page and the POI page the account sat at
// 50% most days. D1's free plan allows 100,000 written rows a day, so these values cost nothing
// that matters there. Only the Ask the mods vectors stay in KV (written once per deploy).
//
// The store keeps KV's shape (get(key, "json"), put(key, string), delete(key)) so the callers
// read the same. The first use copies the old KV values across once, so nothing is lost on
// the deploy that switches over.

const SCHEMA = `CREATE TABLE IF NOT EXISTS site_values (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

// Every key the site used to keep in KV, copied into D1 once.
export const MIGRATED_KEYS = ["snapshot", "trending", "related", "banner", "summary:webhook", "summary:last", "watch:last", "follow:last", "follow:seen"];
const MIGRATED_MARKER = "store:migrated";

/** @type {WeakMap<object, Promise<unknown>>} */
const ready = new WeakMap();

/** @param {D1Database} db @param {KVNamespace | undefined} kv */
function ensureReady(db, kv) {
  let promise = ready.get(db);
  if (!promise) {
    promise = (async () => {
      await db.prepare(SCHEMA).run();
      const marker = await db.prepare("SELECT 1 AS done FROM site_values WHERE key = ?1").bind(MIGRATED_MARKER).first();
      if (marker || !kv) return;
      const now = new Date().toISOString();
      for (const key of MIGRATED_KEYS) {
        let value = null;
        try {
          value = await kv.get(key);
        } catch (error) {
          // KV over its daily limit: carry on without the old value rather than fail.
          console.warn(`[store] could not copy ${key} from KV: ${error}`);
        }
        if (value !== null) {
          await db.prepare("INSERT OR IGNORE INTO site_values (key, value, updated_at) VALUES (?1, ?2, ?3)").bind(key, value, now).run();
        }
      }
      await db.prepare("INSERT OR REPLACE INTO site_values (key, value, updated_at) VALUES (?1, '1', ?2)").bind(MIGRATED_MARKER, now).run();
    })();
    promise.catch(() => ready.delete(db));
    ready.set(db, promise);
  }
  return promise;
}

/**
 * @typedef {{
 *   get<T = unknown>(key: string, type: "json"): Promise<T | null>,
 *   get(key: string, type?: "text"): Promise<string | null>,
 *   put(key: string, value: string): Promise<void>,
 *   delete(key: string): Promise<void>,
 * }} SiteStore
 */

/**
 * The site's value store: D1 when the database is bound, KV otherwise (local tests, or a
 * deploy without the database).
 * @param {{ DOWNLOADS_DB?: D1Database, STATS?: KVNamespace }} env
 * @returns {SiteStore}
 */
export function siteStore(env) {
  const db = env.DOWNLOADS_DB;
  const kv = env.STATS;
  if (!db) {
    if (!kv) throw new Error("No DOWNLOADS_DB or STATS binding");
    return /** @type {SiteStore} */ ({
      get: (key, type) => (type === "json" ? kv.get(key, "json") : kv.get(key)),
      put: (key, value) => kv.put(key, value),
      delete: (key) => kv.delete(key),
    });
  }
  return /** @type {SiteStore} */ ({
    async get(key, type) {
      await ensureReady(db, kv);
      const row = await db.prepare("SELECT value FROM site_values WHERE key = ?1").bind(key).first();
      if (!row) return null;
      const text = String(row.value);
      if (type !== "json") return text;
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    },
    async put(key, value) {
      await ensureReady(db, kv);
      await db
        .prepare("INSERT INTO site_values (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
        .bind(key, String(value), new Date().toISOString())
        .run();
    },
    async delete(key) {
      await ensureReady(db, kv);
      await db.prepare("DELETE FROM site_values WHERE key = ?1").bind(key).run();
    },
  });
}
