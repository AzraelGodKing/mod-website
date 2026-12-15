import { test } from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { dailyTotals, rankTrending, trending } from "../src/downloads/trending.mjs";
import { recordDownload, recordStoreDay } from "../src/downloads/count.mjs";
import { checkGameBuilds, confirmMods, gameBuilds, modChecks, modStatuses, parseSteamBuild, updateBuild, versionFromNews } from "../src/gamewatch/watch.mjs";
import { cleanUserId, cleanWebhook, handleFollow, newVersions, notifyFollowers } from "../src/follow/follow.mjs";
import { handleReviews, listNotes, reviewsFor, saveReview, setNoteStatus } from "../src/reviews/reviews.mjs";
import { handlePacks, packId, readPack, savePack } from "../src/packs/packs.mjs";
import { packReadme } from "../src/downloads/bundle.mjs";
import { compareVersions } from "../src/downloads/latest.mjs";

const SITE = "https://azraelsmods.com";
const turnstileOk = (action) => async (url) =>
  String(url).includes("turnstile") ? Response.json({ success: true, action, hostname: "azraelsmods.com" }) : new Response("unexpected", { status: 500 });
const post = (path, body, ip = "203.0.113.9") =>
  new Request(`${SITE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: SITE, "cf-connecting-ip": ip },
    body: JSON.stringify(body),
  });
const get = (path, ip = "203.0.113.9") => new Request(`${SITE}${path}`, { headers: { "cf-connecting-ip": ip } });
const baseEnv = (db) => ({ DOWNLOADS_DB: db, TURNSTILE_SECRET: "secret", TURNSTILE_HOSTNAMES: "azraelsmods.com" });

function memoryKv() {
  const store = new Map();
  return {
    async get(key, type) {
      const value = store.get(key);
      return value === undefined ? null : type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
}

// ---- Trending ----

test("daily totals add site clicks to store and Steam gains, ignoring drops", () => {
  const days = ["2026-12-13", "2026-12-14"];
  const mods = dailyTotals(
    [{ key: "rimworld/a", day: "2026-12-14", count: 3 }],
    [
      { key: "rimworld/a", day: "2026-12-12", thunderstore: null, nexus: 10, steam: 100 },
      { key: "rimworld/a", day: "2026-12-13", thunderstore: null, nexus: 12, steam: 98 },
      { key: "rimworld/a", day: "2026-12-14", thunderstore: null, nexus: 15, steam: 105 },
    ],
    days,
  );
  assert.deepEqual(mods["rimworld/a"], [2, 3 + 3 + 7]);
});

test("popular ranks by the week; rising by growth over the week before", () => {
  const fourteen = (before, week) => [...Array(7).fill(before), ...Array(7).fill(week)];
  const ranked = rankTrending({
    "a/steady": fourteen(10, 10),
    "a/climber": fourteen(1, 4),
    "a/new": fourteen(0, 1),
    "a/tiny": fourteen(0, 0.5),
    "a/private": fourteen(50, 50),
  }, new Set(["a/steady", "a/climber", "a/new", "a/tiny"]));
  assert.deepEqual(ranked.popular.map((row) => row.key), ["a/steady", "a/climber", "a/new"]);
  assert.deepEqual(ranked.rising.map((row) => row.key), ["a/climber", "a/new"]);
  assert.equal(ranked.rising[1].isNew, true);
  assert.equal(ranked.rising[0].growth, 300);
  assert.equal(ranked.popular[0].spark.length, 7);
});

test("trending reads the daily tables and copes with none", async () => {
  const empty = sqliteD1();
  assert.deepEqual((await trending(empty)).popular, []);
  const db = sqliteD1();
  const now = new Date("2026-12-15T12:00:00Z");
  for (let i = 0; i < 6; i += 1) await recordDownload(db, "sun-haven/x", "1.0.0", now);
  await recordStoreDay(db, { "sun-haven/x": { thunderstore: { downloads: 100 } } }, new Date("2026-12-14T12:00:00Z"));
  await recordStoreDay(db, { "sun-haven/x": { thunderstore: { downloads: 110 } } }, now);
  const result = await trending(db, undefined, now);
  assert.equal(result.popular[0].key, "sun-haven/x");
  assert.equal(result.popular[0].week, 16);
});

// ---- Game update watch ----

test("Steam build and version name are read from their answers", () => {
  const build = parseSteamBuild({ data: { 251570: { depots: { branches: { public: { buildid: "20841234", timeupdated: "1765800000" } } } } } }, 251570);
  assert.deepEqual(build, { build: "20841234", releasedAt: new Date(1765800000 * 1000).toISOString() });
  assert.equal(parseSteamBuild({ data: {} }, 251570), null);
  const news = { appnews: { newsitems: [
    { title: "Dev diary: what's next", date: 1765800000 },
    { title: "V2.4 (b7) Stable is live!", date: 1765790000 },
    { title: "V2.3 Stable", date: 1760000000 },
  ] } };
  assert.equal(versionFromNews(news, build.releasedAt), "2.4 (b7)");
  assert.equal(versionFromNews({ appnews: { newsitems: [{ title: "RimWorld 1.6.4633 update", date: 1765800000 }] } }, build.releasedAt), "1.6.4633");
  assert.equal(versionFromNews(news, "2020-01-01T00:00:00Z"), null);
});

test("a new build flags mods until confirmed or updated; minor builds don't", async () => {
  const db = sqliteD1();
  let buildId = "100";
  let time = 1765000000;
  const fetchImpl = async (url) => {
    if (String(url).includes("steamcmd")) {
      const app = String(url).split("/").pop();
      return Response.json({ data: { [app]: { depots: { branches: { public: { buildid: buildId, timeupdated: String(time) } } } } } });
    }
    return Response.json({ appnews: { newsitems: [{ title: "Patch 1.2.3", date: time }] } });
  };
  assert.deepEqual(await checkGameBuilds(db, fetchImpl), [], "the first look only remembers");
  const roster = [
    { key: "rimworld/a", game: "rimworld" },
    { key: "rimworld/b", game: "rimworld" },
    { key: "rimworld/c", game: "rimworld" },
  ];
  const latest = { "rimworld/b": { uploadedAt: new Date((time + 60) * 1000).toISOString() } };
  let games = await gameBuilds(db);
  assert.equal(games.rimworld.patch.label, "1.2.3");
  let statuses = modStatuses(games, {}, roster, latest);
  assert.deepEqual(statuses, { "rimworld/a": "unchecked", "rimworld/b": "ok", "rimworld/c": "unchecked" });
  await confirmMods(db, ["rimworld/a"], new Date((time + 120) * 1000));
  statuses = modStatuses(games, await modChecks(db), roster, latest);
  assert.equal(statuses["rimworld/a"], "ok");

  buildId = "101";
  time += 86400;
  const changed = await checkGameBuilds(db, fetchImpl);
  assert.equal(changed.length, 3);
  games = await gameBuilds(db);
  statuses = modStatuses(games, await modChecks(db), roster, latest);
  assert.deepEqual(Object.values(statuses), ["unchecked", "unchecked", "unchecked"]);
  assert.equal(await updateBuild(db, "rimworld", "101", { minor: true }), true);
  games = await gameBuilds(db);
  assert.equal(games.rimworld.patch.build, "100");
  assert.equal(games.rimworld.latest.build, "101");
  assert.equal(modStatuses(games, await modChecks(db), roster, latest)["rimworld/a"], "ok");
  assert.equal(modStatuses({}, {}, roster, latest)["rimworld/a"], "unknown");
});

// ---- Follow on Discord ----

test("webhook links and user ids are checked", () => {
  assert.equal(cleanWebhook(" https://discordapp.com/api/webhooks/123456789/abcdefghijklmnopqrstuvwxyz_-1?wait=true "), "https://discord.com/api/webhooks/123456789/abcdefghijklmnopqrstuvwxyz_-1");
  assert.equal(cleanWebhook("https://evil.example/api/webhooks/1/abc"), null);
  assert.equal(cleanUserId("<@123456789012345678>"), "123456789012345678");
  assert.equal(cleanUserId("azrael#0001"), null);
});

test("new versions are found against the highest version seen", () => {
  assert.deepEqual(newVersions(null, { a: { version: "1.0.0" } }, compareVersions), { changed: [], next: { a: "1.0.0" } });
  const result = newVersions({ a: "1.0.0", b: "2.0.0" }, { a: { version: "1.1.0" }, b: { version: "1.9.0" }, c: { version: "0.1.0" } }, compareVersions);
  assert.deepEqual(result.changed, [{ key: "a", version: "1.1.0" }]);
  assert.deepEqual(result.next, { a: "1.1.0", b: "2.0.0", c: "0.1.0" });
});

const describe = (key) => (key === "7-days-to-die/storage-backpack" ? { name: "Storage Backpack", gameName: "7 Days to Die" } : undefined);
const HOOK = "https://discord.com/api/webhooks/123456789/abcdefghijklmnopqrstuvwxyz";

test("following by webhook posts a hello, then pings once per new version", async () => {
  const db = sqliteD1();
  const sent = [];
  let hookStatus = 204;
  const fetchImpl = async (url, init) => {
    if (String(url).includes("turnstile")) return Response.json({ success: true, action: "follow", hostname: "azraelsmods.com" });
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(null, { status: hookStatus });
  };
  const env = { ...baseEnv(db), STATS: memoryKv() };
  const config = await handleFollow(get("/api/follow/config"), env, new URL(`${SITE}/api/follow/config`), describe, fetchImpl);
  assert.deepEqual(await config.json(), { webhook: true, dm: false, invite: null });
  const bad = await handleFollow(post("/api/follow", { mods: ["7-days-to-die/storage-backpack"], kind: "webhook", target: "nope", turnstileToken: "t" }), env, new URL(`${SITE}/api/follow`), describe, fetchImpl);
  assert.equal(bad.status, 400);
  const dm = await handleFollow(post("/api/follow", { mods: ["7-days-to-die/storage-backpack"], kind: "dm", target: "123456789012345678", turnstileToken: "t" }), env, new URL(`${SITE}/api/follow`), describe, fetchImpl);
  assert.equal(dm.status, 503, "DMs need the bot token");
  const ok = await handleFollow(post("/api/follow", { mods: ["7-days-to-die/storage-backpack", "nope/nope"], kind: "webhook", target: HOOK, turnstileToken: "t" }), env, new URL(`${SITE}/api/follow`), describe, fetchImpl);
  assert.equal(ok.status, 200);
  assert.match(sent[0].body.content, /Storage Backpack gets a new version/);
  const token = sent[0].body.content.match(/t=([0-9a-f]{32})/)[1];

  const latest = (version) => ({ "7-days-to-die/storage-backpack": { version } });
  assert.deepEqual(await notifyFollowers(env, latest("1.1.0"), describe, compareVersions, fetchImpl), { sent: 0 }, "first look remembers");
  assert.equal((await notifyFollowers(env, latest("1.2.0"), describe, compareVersions, fetchImpl)).sent, 1);
  assert.equal(sent[1].body.embeds[0].title, "Storage Backpack 1.2.0 is out");
  assert.equal((await notifyFollowers(env, latest("1.2.0"), describe, compareVersions, fetchImpl)).sent, 0);

  // A deleted webhook drops the follow.
  hookStatus = 404;
  await notifyFollowers(env, latest("1.3.0"), describe, compareVersions, fetchImpl);
  hookStatus = 204;
  assert.equal((await notifyFollowers(env, latest("1.4.0"), describe, compareVersions, fetchImpl)).sent, 0);

  const stop = await handleFollow(get(`/api/follow/stop?t=${token}`), env, new URL(`${SITE}/api/follow/stop?t=${token}`), describe, fetchImpl);
  assert.equal(stop.status, 200);
});

test("following by DM waits for the confirm link", async () => {
  const db = sqliteD1();
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes("turnstile")) return Response.json({ success: true, action: "follow", hostname: "azraelsmods.com" });
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (String(url).endsWith("/users/@me/channels")) return Response.json({ id: "555" });
    return Response.json({ id: "1" });
  };
  const env = { ...baseEnv(db), STATS: memoryKv(), DISCORD_BOT_TOKEN: "bot" };
  const res = await handleFollow(post("/api/follow", { mods: ["7-days-to-die/storage-backpack"], kind: "dm", target: "123456789012345678", turnstileToken: "t" }), env, new URL(`${SITE}/api/follow`), describe, fetchImpl);
  assert.equal(res.status, 200);
  const token = calls[1].body.content.match(/t=([0-9a-f]{32})/)[1];
  const latest = (version) => ({ "7-days-to-die/storage-backpack": { version } });
  await notifyFollowers(env, latest("1.0.0"), describe, compareVersions, fetchImpl);
  assert.equal((await notifyFollowers(env, latest("1.1.0"), describe, compareVersions, fetchImpl)).sent, 0, "not confirmed yet");
  await handleFollow(get(`/api/follow/confirm?t=${token}`), env, new URL(`${SITE}/api/follow/confirm?t=${token}`), describe, fetchImpl);
  assert.equal((await notifyFollowers(env, latest("1.2.0"), describe, compareVersions, fetchImpl)).sent, 1);
  assert.equal(calls.at(-1).url, "https://discord.com/api/v10/channels/555/messages");
});

// ---- Reviews ----

test("thumbs count at once; notes wait for approval and go back when changed", async () => {
  const db = sqliteD1();
  await saveReview(db, { key: "rimworld/a", voter: "v1", thumb: 1, note: "Love it" });
  await saveReview(db, { key: "rimworld/a", voter: "v2", thumb: -1, note: "" });
  let view = await reviewsFor(db, "rimworld/a", "v1");
  assert.equal(view.up, 1);
  assert.equal(view.down, 1);
  assert.deepEqual(view.notes, []);
  assert.equal(view.mine.status, "pending");
  const [note] = await listNotes(db);
  assert.equal(await setNoteStatus(db, note.id, "approved"), true);
  view = await reviewsFor(db, "rimworld/a", "v2");
  assert.equal(view.notes[0].note, "Love it");
  assert.equal(view.mine.thumb, -1);
  await saveReview(db, { key: "rimworld/a", voter: "v1", thumb: 1, note: "Love it" });
  assert.equal((await reviewsFor(db, "rimworld/a", "x")).notes.length, 1, "same note stays approved");
  await saveReview(db, { key: "rimworld/a", voter: "v1", thumb: 1, note: "Edited" });
  assert.equal((await reviewsFor(db, "rimworld/a", "x")).notes.length, 0, "a changed note waits again");
});

test("the review endpoint needs a known mod, a thumb and Turnstile", async () => {
  const db = sqliteD1();
  const env = baseEnv(db);
  const known = new Set(["rimworld/a"]);
  const call = (body) => handleReviews(post("/api/reviews", body), env, new URL(`${SITE}/api/reviews`), known, turnstileOk("review"));
  assert.equal((await call({ mod: "rimworld/zzz", thumb: 1, turnstileToken: "t" })).status, 404);
  assert.equal((await call({ mod: "rimworld/a", thumb: 5, turnstileToken: "t" })).status, 400);
  assert.equal((await call({ mod: "rimworld/a", thumb: 1, note: "x".repeat(301), turnstileToken: "t" })).status, 400);
  assert.equal((await call({ mod: "rimworld/a", thumb: 1 })).status, 403);
  const saved = await call({ mod: "rimworld/a", thumb: 1, note: "<b>Great</b> mod", turnstileToken: "t" });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).mine.note, "Great mod");
  const removed = await call({ mod: "rimworld/a", thumb: 0 });
  assert.equal((await removed.json()).up, 0);
  const totals = await handleReviews(get("/api/reviews/totals"), env, new URL(`${SITE}/api/reviews/totals`), known);
  assert.deepEqual((await totals.json()).mods, {});
});

// ---- Packs ----

test("the same picks give the same pack link", async () => {
  const db = sqliteD1();
  const one = await savePack(db, { game: "rimworld", mods: ["b", "a"], name: "", voter: "v" });
  const two = await savePack(db, { game: "rimworld", mods: ["a", "b"], name: "", voter: "v" });
  assert.equal(one.id, two.id);
  assert.match(one.id, /^[a-z2-9]{8}$/);
  assert.notEqual(one.id, await packId("rimworld", ["a", "b"], "Named"));
  const pack = await readPack(db, one.id, true);
  assert.deepEqual(pack.mods, ["b", "a"]);
  assert.equal(pack.views, 1);
});

test("the pack endpoint saves known mods and reads them back", async () => {
  const db = sqliteD1();
  const env = baseEnv(db);
  const slugs = { rimworld: new Set(["a", "b"]) };
  const made = await handlePacks(post("/api/packs", { game: "rimworld", mods: ["a", "zzz", "b"], name: "Cozy" }), env, new URL(`${SITE}/api/packs`), slugs);
  const { id, url } = await made.json();
  assert.equal(url, `${SITE}/p/${id}`);
  assert.equal((await handlePacks(post("/api/packs", { game: "rimworld", mods: [] }), env, new URL(`${SITE}/api/packs`), slugs)).status, 400);
  assert.equal((await handlePacks(post("/api/packs", { game: "nope", mods: ["a"] }), env, new URL(`${SITE}/api/packs`), slugs)).status, 400);
  slugs.rimworld.delete("b");
  const read = await handlePacks(get(`/api/packs/${id}`), env, new URL(`${SITE}/api/packs/${id}`), slugs);
  const pack = await read.json();
  assert.deepEqual(pack.mods, ["a"]);
  assert.deepEqual(pack.gone, ["b"]);
  assert.equal(pack.name, "Cozy");
});

test("a pack zip README says where the mods go", () => {
  const text = packReadme({ slug: "sun-haven", name: "Sun Haven" }, [{ name: "Museum Tracker", version: "1.0.0" }], "https://azraelsmods.com/p/abcdefgh");
  assert.match(text, /BepInEx\/plugins/);
  assert.match(text, /- Museum Tracker v1\.0\.0/);
  assert.match(text, /p\/abcdefgh/);
});

test("a game's follow page replaces only that game's picks, and the manage link edits them", async () => {
  const db = sqliteD1();
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes("turnstile")) return Response.json({ success: true, action: "follow", hostname: "azraelsmods.com" });
    sent.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  };
  const known = new Set(["rimworld/a", "rimworld/b", "rimworld/c", "sun-haven/x"]);
  const describeAny = (key) => (known.has(key) ? { name: key, gameName: key.split("/")[0] } : undefined);
  const env = { ...baseEnv(db), STATS: memoryKv() };
  const follow = (body) => handleFollow(post("/api/follow", { kind: "webhook", target: HOOK, turnstileToken: "t", ...body }), env, new URL(`${SITE}/api/follow`), describeAny, fetchImpl);
  const first = await (await follow({ game: "sun-haven", mods: ["sun-haven/x"] })).json();
  const second = await (await follow({ game: "rimworld", mods: ["rimworld/a", "rimworld/b", "sun-haven/x"] })).json();
  assert.equal(first.token, second.token, "one token per webhook");
  assert.match(sent[1].content, /\/rimworld\/follow\/\?t=/);
  await follow({ game: "rimworld", mods: ["rimworld/c"] });
  const manageUrl = (game) => new URL(`${SITE}/api/follow/manage?t=${first.token}&game=${game}`);
  const read = async (game) => (await (await handleFollow(get(manageUrl(game).pathname + manageUrl(game).search), env, manageUrl(game), describeAny, fetchImpl)).json());
  assert.deepEqual((await read("rimworld")).mods, ["rimworld/c"], "the page's list replaced the old picks");
  assert.deepEqual((await read("sun-haven")).mods, ["sun-haven/x"], "other games untouched");
  assert.match((await read("rimworld")).where, /^Webhook …/);
  assert.doesNotMatch((await read("rimworld")).where, /abcdefghij/, "the webhook secret is never shown");

  const manage = (body) => handleFollow(post("/api/follow/manage", body), env, new URL(`${SITE}/api/follow/manage`), describeAny, fetchImpl);
  assert.equal((await manage({ t: "0".repeat(32), game: "rimworld", mods: [] })).status, 404);
  assert.equal((await manage({ t: first.token, game: "rimworld", mods: ["rimworld/a", "rimworld/b"] })).status, 200);
  assert.deepEqual((await read("rimworld")).mods, ["rimworld/a", "rimworld/b"]);
  await manage({ t: first.token, game: "rimworld", mods: [] });
  assert.deepEqual((await read("rimworld")).mods, []);
  assert.deepEqual((await read("sun-haven")).mods, ["sun-haven/x"]);
});

test("admin lists followers without webhook secrets and can remove them", async () => {
  const { addFollows, listFollowers, removeFollower } = await import("../src/follow/follow.mjs");
  const db = sqliteD1();
  const one = await addFollows(db, { kind: "webhook", target: HOOK, mods: ["rimworld/a", "rimworld/b"], confirmed: true });
  await addFollows(db, { kind: "dm", target: "123456789012345678", mods: ["sun-haven/x"], confirmed: false });
  let list = await listFollowers(db);
  assert.equal(list.length, 2);
  const hook = list.find((entry) => entry.kind === "webhook");
  assert.deepEqual(hook.mods, ["rimworld/a", "rimworld/b"]);
  assert.equal(hook.confirmed, true);
  assert.doesNotMatch(JSON.stringify(list), /abcdefghij/, "the webhook secret is never listed");
  assert.equal(await removeFollower(db, one.token, "rimworld/a"), 1);
  assert.deepEqual((await listFollowers(db)).find((entry) => entry.kind === "webhook").mods, ["rimworld/b"]);
  assert.equal(await removeFollower(db, one.token), 1);
  list = await listFollowers(db);
  assert.deepEqual(list.map((entry) => entry.kind), ["dm"]);
});

test("admin can delete a shared pack", async () => {
  const { deletePack } = await import("../src/packs/packs.mjs");
  const db = sqliteD1();
  const { id } = await savePack(db, { game: "rimworld", mods: ["a"], name: "", voter: "v" });
  assert.equal(await deletePack(db, id), true);
  assert.equal(await readPack(db, id), null);
  assert.equal(await deletePack(db, id), false);
});

test("packs nobody downloads for six months are deleted", async () => {
  const { prunePacks, touchPack, topPacks } = await import("../src/packs/packs.mjs");
  const db = sqliteD1();
  const day = 86400000;
  const start = new Date("2026-01-01T00:00:00Z");
  const old = await savePack(db, { game: "rimworld", mods: ["a"], name: "Old", voter: "v" }, start);
  const used = await savePack(db, { game: "rimworld", mods: ["b"], name: "Used", voter: "v" }, start);
  const fresh = await savePack(db, { game: "rimworld", mods: ["c"], name: "Fresh", voter: "v" }, new Date(start.getTime() + 100 * day));
  assert.equal(await touchPack(db, used.id, new Date(start.getTime() + 150 * day)), true);
  assert.equal(await touchPack(db, "zzzzzzzz"), false);
  // 182 days in: nothing is old enough yet.
  assert.equal(await prunePacks(db, new Date(start.getTime() + 182 * day)), 0);
  // 184 days in: only the pack never downloaded since it was made goes.
  assert.equal(await prunePacks(db, new Date(start.getTime() + 184 * day)), 1);
  assert.equal(await readPack(db, old.id), null);
  const kept = await readPack(db, used.id);
  assert.equal(kept.downloads, 1);
  assert.ok(kept.lastDownloadAt);
  assert.ok(await readPack(db, fresh.id));
  const { packs } = await topPacks(db);
  assert.equal(packs.find((pack) => pack.id === used.id).deletesAt, new Date(start.getTime() + 333 * day).toISOString());
});

test("packs saved before download tracking get the new columns", async () => {
  const db = sqliteD1();
  await db.prepare("CREATE TABLE mod_packs (id TEXT PRIMARY KEY, game TEXT NOT NULL, mods TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', voter TEXT, created_at TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0)").run();
  await db.prepare("INSERT INTO mod_packs (id, game, mods, name, voter, created_at) VALUES ('abcdefgh', 'rimworld', 'a', '', 'v', '2026-12-01T00:00:00Z')").run();
  const { touchPack } = await import("../src/packs/packs.mjs");
  assert.equal(await touchPack(db, "abcdefgh"), true);
  assert.equal((await readPack(db, "abcdefgh")).downloads, 1);
});
