import { test } from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { handleFollow, notifyFollowers, sendDigests, digestMessage } from "../src/follow/follow.mjs";
import { compareVersions } from "../src/downloads/latest.mjs";
import { saveReview, setNoteStatus, setReply, reviewsFor, listNotes } from "../src/reviews/reviews.mjs";
import { handlePatchVotes, patchVoteTotals } from "../src/gamewatch/votes.mjs";
import { relatedMods, savePack, touchPack } from "../src/packs/packs.mjs";
import { packLoadOrder } from "../src/data/load-order.mjs";
import { cleanBanner, liveBanner } from "../src/banner/banner.mjs";
import { summaryFacts, summaryMessage } from "../src/summary/weekly.mjs";

const SITE = "https://azraelsmods.com";
const post = (path, body, ip = "203.0.113.9") =>
  new Request(`${SITE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: SITE, "cf-connecting-ip": ip },
    body: JSON.stringify(body),
  });
const get = (path, ip = "203.0.113.9") => new Request(`${SITE}${path}`, { headers: { "cf-connecting-ip": ip } });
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
    async delete(key) {
      store.delete(key);
    },
  };
}
const HOOK = "https://discord.com/api/webhooks/123456789/abcdefghijklmnopqrstuvwxyz";
const describe = (key) =>
  ({ "rimworld/a": { name: "Mod A", gameName: "RimWorld" }, "rimworld/b": { name: "Mod B", gameName: "RimWorld" } })[key];

test("weekly digest followers get one Monday message instead of one per update", async () => {
  const db = sqliteD1();
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes("turnstile")) return Response.json({ success: true, action: "follow", hostname: "azraelsmods.com" });
    sent.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  };
  const env = { DOWNLOADS_DB: db, TURNSTILE_SECRET: "s", TURNSTILE_HOSTNAMES: "azraelsmods.com", STATS: memoryKv() };
  const res = await handleFollow(
    post("/api/follow", { game: "rimworld", mods: ["rimworld/a", "rimworld/b"], digest: true, kind: "webhook", target: HOOK, turnstileToken: "t" }),
    env,
    new URL(`${SITE}/api/follow`),
    describe,
    fetchImpl,
  );
  assert.equal(res.status, 200);
  assert.match(sent[0].content, /Monday summary/);
  const token = (await res.json()).token;
  const manage = await handleFollow(get(`/api/follow/manage?t=${token}&game=rimworld`), env, new URL(`${SITE}/api/follow/manage?t=${token}&game=rimworld`), describe, fetchImpl);
  assert.equal((await manage.json()).digest, true);

  const latest = (a, b) => ({ "rimworld/a": { version: a }, "rimworld/b": { version: b } });
  await notifyFollowers(env, latest("1.0.0", "1.0.0"), describe, compareVersions, fetchImpl);
  assert.equal((await notifyFollowers(env, latest("1.1.0", "1.0.0"), describe, compareVersions, fetchImpl)).sent, 0, "held for the digest");
  await notifyFollowers(env, latest("1.2.0", "2.0.0"), describe, compareVersions, fetchImpl);
  assert.equal(sent.length, 1, "nothing sent before Monday");
  assert.equal((await sendDigests(env, describe, fetchImpl)).sent, 1);
  const digest = sent[1].embeds[0];
  assert.equal(digest.title, "This week: 2 mod updates");
  assert.match(digest.description, /Mod A 1\.2\.0/);
  assert.match(digest.description, /Mod B 2\.0\.0/);
  assert.equal((await sendDigests(env, describe, fetchImpl)).sent, 0, "a quiet week sends nothing");

  // Switching back to every update through the manage link.
  await handleFollow(post("/api/follow/manage", { t: token, game: "rimworld", mods: ["rimworld/a"], digest: false }), env, new URL(`${SITE}/api/follow/manage`), describe, fetchImpl);
  assert.equal((await notifyFollowers(env, latest("1.3.0", "2.0.0"), describe, compareVersions, fetchImpl)).sent, 1);
});

test("digest message lists updates and keeps the stop link", () => {
  const message = digestMessage([{ key: "rimworld/a", version: "1.0.0", name: "Mod A", gameName: "RimWorld" }], "f".repeat(32));
  assert.equal(message.embeds[0].title, "This week: 1 mod update");
  assert.match(message.embeds[0].description, /api\/follow\/stop\?t=f{32}/);
});

test("Azrael's reply shows under an approved note", async () => {
  const db = sqliteD1();
  await saveReview(db, { key: "rimworld/a", voter: "v1", thumb: 1, note: "Great mod" });
  const [note] = await listNotes(db);
  assert.equal(await setReply(db, note.id, "  Thanks!  "), true);
  assert.equal((await reviewsFor(db, "rimworld/a", "x")).notes.length, 0, "still waiting for approval");
  await setNoteStatus(db, note.id, "approved");
  const shown = (await reviewsFor(db, "rimworld/a", "x")).notes[0];
  assert.equal(shown.reply, "Thanks!");
  assert.ok(shown.replyAt);
  await setReply(db, note.id, "");
  assert.equal((await reviewsFor(db, "rimworld/a", "x")).notes[0].reply, null);
  assert.equal(await setReply(db, "nope", "x"), false);
});

test("reviews table from before replies gets the new columns", async () => {
  const db = sqliteD1();
  await db.prepare("CREATE TABLE mod_reviews (id TEXT PRIMARY KEY, mod_key TEXT NOT NULL, voter TEXT NOT NULL, thumb INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'none', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (mod_key, voter))").run();
  await saveReview(db, { key: "rimworld/a", voter: "v1", thumb: 1, note: "Old" });
  const [note] = await listNotes(db);
  assert.equal(await setReply(db, note.id, "Hi"), true);
});

test("patch votes count per patch, one per visitor, and can be taken back", async () => {
  const db = sqliteD1();
  await db.prepare("CREATE TABLE IF NOT EXISTS game_builds (game TEXT NOT NULL, build TEXT NOT NULL, label TEXT NOT NULL, released_at TEXT NOT NULL, seen_at TEXT NOT NULL, minor INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (game, build))").run();
  await db.prepare("INSERT INTO game_builds VALUES ('rimworld', '100', 'V1.6', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 0)").run();
  const env = { DOWNLOADS_DB: db, TURNSTILE_SECRET: "s", TURNSTILE_HOSTNAMES: "azraelsmods.com" };
  const keys = new Set(["rimworld/a"]);
  const vote = (works, ip) => handlePatchVotes(post("/api/patch-votes", { mod: "rimworld/a", works }, ip), env, new URL(`${SITE}/api/patch-votes`), keys);
  assert.equal((await vote("maybe", "1.1.1.1")).status, 400);
  await vote(true, "1.1.1.1");
  await vote(false, "2.2.2.2");
  let data = await (await vote(false, "1.1.1.1")).json();
  assert.deepEqual([data.works, data.broke, data.mine], [0, 2, "broke"], "a second vote changes the first");
  data = await (await vote(null, "1.1.1.1")).json();
  assert.deepEqual([data.works, data.broke, data.mine], [0, 1, null]);
  const read = await (await handlePatchVotes(get("/api/patch-votes?mod=rimworld/a", "2.2.2.2"), env, new URL(`${SITE}/api/patch-votes?mod=rimworld/a`), keys)).json();
  assert.equal(read.patch.label, "V1.6");
  assert.equal(read.mine, "broke");
  assert.equal((await handlePatchVotes(get("/api/patch-votes?mod=nope/x"), env, new URL(`${SITE}/api/patch-votes?mod=nope/x`), keys)).status, 404);
  assert.deepEqual(await patchVoteTotals(db, { rimworld: { patch: { build: "100" } } }), { "rimworld/a": { works: 0, broke: 1 } });
  // A new patch starts again.
  assert.deepEqual(await patchVoteTotals(db, { rimworld: { patch: { build: "101" } } }), {});
});

test("often downloaded with needs two packs and weighs downloads", async () => {
  const db = sqliteD1();
  const known = new Set(["rimworld/a", "rimworld/b", "rimworld/c", "rimworld/d"]);
  await savePack(db, { game: "rimworld", mods: ["a", "b"], name: "1", voter: "v" });
  assert.deepEqual(await relatedMods(db, known), {}, "one pack is not enough");
  await savePack(db, { game: "rimworld", mods: ["a", "b", "c"], name: "2", voter: "v" });
  const third = await savePack(db, { game: "rimworld", mods: ["a", "c", "zzz"], name: "3", voter: "v" });
  await touchPack(db, third.id);
  await touchPack(db, third.id);
  const related = await relatedMods(db, known);
  assert.deepEqual(related["rimworld/a"], ["rimworld/c", "rimworld/b"], "c's packs were downloaded more");
  assert.deepEqual(related["rimworld/b"], ["rimworld/a"]);
  assert.equal(related["rimworld/d"], undefined);
});

const rules = (packageId, extra = {}) => ({ packageId, dependencies: [], incompatible: [], loadAfter: [], loadBefore: [], ...extra });
test("pack load order follows About.xml rules and lists what is missing", () => {
  const harmony = [{ id: "brrainz.harmony", name: "Harmony" }];
  const picked = [
    { name: "Azrael", slug: "azrael", rules: rules("az.azrael", { dependencies: harmony, loadAfter: ["az.strata", "az.homesteader"] }) },
    { name: "Strata", slug: "strata", rules: rules("az.strata", { dependencies: harmony, loadAfter: ["az.homesteader"] }) },
    { name: "Homesteader", slug: "homesteader", rules: rules("az.homesteader", { dependencies: harmony, incompatible: ["az.wellspring"] }) },
    { name: "Wellspring", slug: "wellspring", rules: rules("az.wellspring", { loadBefore: ["az.homesteader"] }) },
  ];
  const result = packLoadOrder(picked);
  assert.deepEqual(result.order.map((mod) => mod.name), ["Wellspring", "Homesteader", "Strata", "Azrael"]);
  assert.deepEqual(result.needs, ["Harmony"]);
  assert.deepEqual(result.clashes, [["Homesteader", "Wellspring"]]);
});

test("banner checks its text, link and end time", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  assert.ok("error" in cleanBanner({ text: "  " }, now));
  assert.ok("error" in cleanBanner({ text: "x", link: "javascript:alert(1)" }, now));
  assert.ok("error" in cleanBanner({ text: "x", link: "//evil.example" }, now));
  assert.ok("error" in cleanBanner({ text: "x", until: "2026-12-14T00:00:00Z" }, now));
  const { banner } = cleanBanner({ text: " Server  restart ", link: "/7-days-to-die", tone: "warn", until: "2026-12-15T13:00:00Z" }, now);
  assert.equal(banner.text, "Server restart");
  assert.equal(banner.tone, "warn");
  assert.equal(liveBanner(banner, now), banner);
  assert.equal(liveBanner(banner, new Date("2026-12-15T13:00:01Z")), null);
  assert.equal(cleanBanner({ text: "x", link: "https://ko-fi.com/x" }, now).banner.link, "https://ko-fi.com/x");
});

test("weekly summary counts the week and names the busy mods", async () => {
  const db = sqliteD1();
  const now = new Date("2026-12-21T00:00:00Z");
  await saveReview(db, { key: "rimworld/a", voter: "v1", thumb: 1, note: "nice" }, new Date("2026-12-18T00:00:00Z"));
  await saveReview(db, { key: "rimworld/a", voter: "v2", thumb: 1, note: "" }, new Date("2026-12-01T00:00:00Z"));
  await savePack(db, { game: "rimworld", mods: ["a"], name: "", voter: "v" }, new Date("2026-12-19T00:00:00Z"));
  const facts = await summaryFacts(db, { week: { total: 120, before: 100, top: [{ key: "rimworld/a", week: 80 }] }, unchecked: 2, broke: [{ key: "rimworld/b", broke: 3 }] }, now);
  assert.equal(facts.reviews, 1);
  assert.equal(facts.notesWaiting, 1);
  assert.equal(facts.packs, 1);
  assert.equal(facts.requests, 0, "missing tables count as nothing");
  const text = summaryMessage(facts, (key) => describe(key)?.name ?? key).embeds[0].description;
  assert.match(text, /Downloads:\*\* 120 \(▲ 20%/);
  assert.match(text, /Mod A \(80\)/);
  assert.match(text, /Players say broke:\*\* Mod B \(3\)/);
  assert.match(text, /not checked on the current patch:\*\* 2/);
});
