import { test } from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { siteStore, MIGRATED_KEYS } from "../src/store/site-store.mjs";
import { isDailyLimitError, limitResetsAt, limitResponse } from "../src/store/limits.mjs";

function countingKv(initial = {}) {
  const map = new Map(Object.entries(initial));
  const kv = {
    map,
    reads: 0,
    writes: 0,
    async get(key, type) {
      kv.reads += 1;
      const value = map.get(key) ?? null;
      return type === "json" && value !== null ? JSON.parse(value) : value;
    },
    async put(key, value) {
      kv.writes += 1;
      map.set(key, value);
    },
    async delete(key) {
      kv.writes += 1;
      map.delete(key);
    },
  };
  return kv;
}

test("site values live in D1 and cost no KV writes", async () => {
  const kv = countingKv();
  const env = { DOWNLOADS_DB: sqliteD1(), STATS: kv };
  const store = siteStore(env);
  await store.put("trending", JSON.stringify({ popular: ["a"] }));
  await store.put("watch:last", JSON.stringify({ at: "now" }));
  assert.deepEqual(await store.get("trending", "json"), { popular: ["a"] });
  assert.equal(await store.get("watch:last"), '{"at":"now"}');
  await store.delete("trending");
  assert.equal(await store.get("trending", "json"), null);
  assert.equal(kv.writes, 0);
});

test("the first use copies the old KV values over once, then never reads KV again", async () => {
  const kv = countingKv({ snapshot: JSON.stringify({ mods: 3 }), banner: JSON.stringify({ text: "hi" }) });
  const db = sqliteD1();
  assert.deepEqual(await siteStore({ DOWNLOADS_DB: db, STATS: kv }).get("snapshot", "json"), { mods: 3 });
  assert.equal(kv.reads, MIGRATED_KEYS.length);
  // A value that was never there (no banner webhook) does not fall back to KV on each request.
  assert.equal(await siteStore({ DOWNLOADS_DB: db, STATS: kv }).get("summary:webhook"), null);
  assert.deepEqual(await siteStore({ DOWNLOADS_DB: db, STATS: kv }).get("banner", "json"), { text: "hi" });
  assert.equal(kv.reads, MIGRATED_KEYS.length);
});

test("without the database the store falls back to KV", async () => {
  const kv = countingKv();
  const store = siteStore({ STATS: kv });
  await store.put("banner", JSON.stringify({ text: "x" }));
  assert.deepEqual(await store.get("banner", "json"), { text: "x" });
  assert.equal(kv.writes, 1);
});

test("the daily limit error is recognised and answered with a 429 that says when it resets", async () => {
  assert.equal(isDailyLimitError(new Error("KV put() limit exceeded for the day.")), true);
  assert.equal(isDailyLimitError(new Error("KV GET failed: 429 Too Many Requests")), true);
  assert.equal(isDailyLimitError(new Error("D1_ERROR: no such table: x")), false);

  const now = new Date("2026-12-21T10:00:00Z");
  assert.equal(limitResetsAt(now).toISOString(), "2026-12-22T00:00:00.000Z");
  const api = limitResponse(new Request("https://azraelsmods.com/api/banner"), now);
  assert.equal(api.status, 429);
  assert.equal(api.headers.get("x-daily-limit"), "1");
  assert.equal(api.headers.get("retry-after"), String(14 * 3600));
  const body = await api.json();
  assert.equal(body.limit, true);
  assert.equal(body.resetsAt, "2026-12-22T00:00:00.000Z");
  const page = limitResponse(new Request("https://azraelsmods.com/badge/x"), now);
  assert.match(page.headers.get("content-type"), /text\/plain/);
});
