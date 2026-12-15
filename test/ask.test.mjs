import { test } from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { buildChunks, cosine, flatten, keywordIndex, rankChunks, tokenize } from "../src/ask/corpus.mjs";
import {
  EMBED_MODEL,
  PER_VISITOR_DAILY,
  SITE_DAILY,
  answerText,
  buildMessages,
  citedSources,
  ensureAskIndex,
  handleAsk,
  packVectors,
  takeQuota,
  unpackVectors,
  writeAnswer,
  ANSWER_MODEL,
  FALLBACK_MODEL,
} from "../src/ask/ask.mjs";
import { answerBlocks, rankMods } from "../src/components/vue/palette-logic.ts";

const mods = [
  {
    slug: "zombie-and-animal-bait",
    name: "Zombie and Animal Bait",
    game: "7-days-to-die",
    gameName: "7 Days to Die",
    description: "A craftable throwable bait that pulls zombies and animals in to eat.",
    version: "1.17.4",
    installs: "Install on the server. Players install nothing.",
    guide: {
      overview: ["Throw it, they come."],
      sections: [{ id: "taming", label: "Taming", features: [{ title: "Thralls", body: "Feed a baited animal to tame it as a thrall." }] }],
      faq: { title: "FAQ", rows: [{ pair: "Cooldown", answer: "Set BaitCooldown in mod/settings.txt." }] },
    },
    changelog: [{ version: "1.17.4", notes: ["Fixed thrall names after a restart."] }],
    commands: { groups: [{ title: "Your thralls", rows: [{ cmd: "/thrall list", does: "List your tamed creatures." }] }] },
  },
  {
    slug: "strata",
    name: "Strata",
    game: "rimworld",
    gameName: "RimWorld",
    description: "Multistory bases with commuting colonists.",
    version: "5.0.3",
    guide: {
      overview: ["Dig down, build up."],
      avoid: [{ name: "MultiFloors", note: "Both change map levels." }],
    },
    changelog: [],
  },
];

const chunks = buildChunks(mods);

test("the corpus has an about chunk per mod, plus sections, FAQ, commands and changelog", () => {
  const ids = chunks.map((chunk) => chunk.id);
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
  for (const id of [
    "7-days-to-die/zombie-and-animal-bait#about",
    "7-days-to-die/zombie-and-animal-bait#s-taming",
    "7-days-to-die/zombie-and-animal-bait#faq",
    "7-days-to-die/zombie-and-animal-bait#commands",
    "7-days-to-die/zombie-and-animal-bait#changes",
    "rimworld/strata#compat",
  ]) {
    assert.ok(ids.includes(id), id);
  }
  const changes = chunks.find((chunk) => chunk.id.endsWith("#changes"));
  assert.equal(changes.url, "/7-days-to-die/zombie-and-animal-bait#changelog");
  assert.match(chunks.find((chunk) => chunk.id === "rimworld/strata#compat").text, /Leave off \/ conflicts: MultiFloors: Both change map levels\./);
});

test("flatten keeps titles with their text", () => {
  assert.deepEqual(flatten([{ title: "A", body: "b" }, "c", null, { cmd: "/x", does: "y" }]), ["A: b", "c", "/x: y"]);
});

test("keyword ranking finds the right mod and nudges the page being viewed", () => {
  const score = keywordIndex(chunks);
  const keyword = score("how do I change the bait cooldown?");
  const best = rankChunks({ chunks, keyword, limit: 1 });
  assert.equal(chunks[best[0]].mod, "7-days-to-die/zombie-and-animal-bait");
  assert.deepEqual(tokenize("How do I use the mod's /thrall list?"), ["use", "thrall", "list"]);
  const conflicts = score("what does it conflict with");
  const onStrata = rankChunks({ chunks, keyword: conflicts, mod: "rimworld/strata", limit: 1 });
  assert.equal(chunks[onStrata[0]].mod, "rimworld/strata");
});

test("meaning scores blend with keywords", () => {
  const keyword = chunks.map(() => 0);
  const semantic = chunks.map((chunk) => (chunk.id === "rimworld/strata#about" ? 0.85 : 0.3));
  assert.equal(chunks[rankChunks({ chunks, keyword, semantic, limit: 1 })[0]].id, "rimworld/strata#about");
  assert.equal(cosine([1, 0], [1, 0]), 1);
  assert.equal(cosine([1, 0], [0, 1]), 0);
});

test("vectors survive the trip through KV", () => {
  const vectors = [Float32Array.from([0.5, -1, 2]), Float32Array.from([3, 4, 5])];
  const back = unpackVectors(packVectors(vectors));
  assert.deepEqual(back.map((vector) => [...vector]), vectors.map((vector) => [...vector]));
});

test("the prompt numbers the sources and keeps the rules in the system message", () => {
  const [system, user] = buildMessages("How?", chunks.slice(0, 2), "Strata");
  assert.match(system.content, /Answer only from the numbered sources/);
  assert.match(user.content, /^The visitor is on the Strata page\./);
  assert.match(user.content, /\[1\] Zombie and Animal Bait\n/);
  assert.match(user.content, /\[2\] /);
});

test("answers lose thinking tags, and sources follow the citations", () => {
  assert.equal(answerText({ response: "<think>hmm</think> Hello [2]." }), "Hello [2].");
  assert.equal(answerText({ choices: [{ message: { content: "Hi" } }] }), "Hi");
  const picked = chunks.slice(0, 4);
  assert.deepEqual(citedSources("A [2]. B [2][9].", picked), [{ title: picked[1].title, url: picked[1].url }]);
  assert.equal(citedSources("No citations.", picked).length > 0, true);
});

test("each visitor and the whole site have a daily cap", async () => {
  const db = sqliteD1();
  for (let i = 0; i < PER_VISITOR_DAILY; i++) assert.equal(await takeQuota(db, "aaa", "2026-12-15"), null);
  assert.equal(await takeQuota(db, "aaa", "2026-12-15"), "visitor");
  assert.equal(await takeQuota(db, "aaa", "2026-12-16"), null, "a new day starts over");
  const busy = sqliteD1();
  await busy.prepare("CREATE TABLE IF NOT EXISTS ask_usage (day TEXT NOT NULL, who TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, who))").run();
  await busy.prepare("INSERT INTO ask_usage (day, who, count) VALUES ('2026-12-15', '*', ?1)").bind(SITE_DAILY).run();
  assert.equal(await takeQuota(busy, "bbb", "2026-12-15"), "site");
});

test("the answer model runs with thinking off and the fallback covers an empty or failed answer", async () => {
  const seen = [];
  const chatShape = {
    async run(model, input) {
      seen.push({ model, input });
      return { choices: [{ message: { role: "assistant", content: "From choices [1]." }, finish_reason: "stop" }] };
    },
  };
  const ok = await writeAnswer(chatShape, [{ role: "user", content: "q" }]);
  assert.equal(ok.text, "From choices [1].");
  assert.equal(ok.model, ANSWER_MODEL);
  assert.deepEqual(seen[0].input.chat_template_kwargs, { enable_thinking: false });

  // All of the budget went to thinking: no content, so the fallback answers.
  const thinker = {
    async run(model) {
      if (model === ANSWER_MODEL) return { choices: [{ message: { content: null, reasoning_content: "hmm" }, finish_reason: "length" }] };
      return { response: "Fallback answer." };
    },
  };
  const fell = await writeAnswer(thinker, []);
  assert.equal(fell.text, "Fallback answer.");
  assert.equal(fell.model, FALLBACK_MODEL);
  assert.match(fell.problems[0], /empty .*finish length/);

  const broken = {
    async run() {
      throw new Error("5007: No such model");
    },
  };
  const none = await writeAnswer(broken, []);
  assert.equal(none.text, "");
  assert.equal(none.problems.length, 2);
  assert.equal(answerText({ choices: [{ message: { content: [{ type: "text", text: "Parts" }] } }] }), "Parts");
  assert.equal(answerText({ response: "<think>unfinished" }), "");
});

// ---- the endpoint, end to end with fakes ----

const corpus = { hash: "abc123", chunks };

function fakeAi() {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input });
      if (model === EMBED_MODEL) return { data: input.text.map((text) => [text.length % 7, text.includes("bait") ? 1 : 0, 1]) };
      return { response: "Set BaitCooldown in mod/settings.txt [1]." };
    },
  };
}

function fakeKv() {
  const map = new Map();
  return {
    map,
    async get(key, type) {
      const value = map.get(key);
      return value === undefined ? null : type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value) {
      map.set(key, value);
    },
  };
}

const assets = { fetch: async () => Response.json(corpus) };

function makeEnv(extra = {}) {
  return {
    AI: fakeAi(),
    STATS: fakeKv(),
    ASSETS: assets,
    DOWNLOADS_DB: sqliteD1(),
    TURNSTILE_SECRET: "secret",
    TURNSTILE_HOSTNAMES: "azraelsmods.com",
    ...extra,
  };
}

const turnstileOk = async () => Response.json({ success: true, action: "ask", hostname: "azraelsmods.com" });

function ask(body, origin = "https://azraelsmods.com") {
  return new Request("https://azraelsmods.com/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json", origin, "cf-connecting-ip": "203.0.113.9" },
    body: JSON.stringify(body),
  });
}

test("Ask the mods answers with cited sources", async () => {
  const env = makeEnv();
  const res = await handleAsk(ask({ question: "How do I change the bait cooldown?", turnstileToken: "t" }), env, { fetchImpl: turnstileOk, cache: null });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.answer, "Set BaitCooldown in mod/settings.txt [1].");
  assert.equal(body.sources[0].url.startsWith("/7-days-to-die/zombie-and-animal-bait"), true);
  const call = env.AI.calls.find((entry) => entry.model !== EMBED_MODEL);
  assert.match(call.input.messages[1].content, /BaitCooldown/);
});

test("Ask the mods refuses other sites, failed checks and empty questions", async () => {
  const env = makeEnv();
  assert.equal((await handleAsk(ask({ question: "Hello there", turnstileToken: "t" }, "https://evil.example"), env, { fetchImpl: turnstileOk, cache: null })).status, 403);
  const rejected = async () => Response.json({ success: false });
  assert.equal((await handleAsk(ask({ question: "Hello there", turnstileToken: "t" }), env, { fetchImpl: rejected, cache: null })).status, 403);
  assert.equal((await handleAsk(ask({ question: "", turnstileToken: "t" }), env, { fetchImpl: turnstileOk, cache: null })).status, 400);
  assert.equal((await handleAsk(ask({ question: "x".repeat(400), turnstileToken: "t" }), env, { fetchImpl: turnstileOk, cache: null })).status, 400);
  assert.equal((await handleAsk(ask({ question: "Hello there", turnstileToken: "t" }), makeEnv({ AI: undefined }), { fetchImpl: turnstileOk, cache: null })).status, 503);
  assert.equal((await handleAsk(new Request("https://azraelsmods.com/api/ask"), env)).status, 405);
});

test("a visitor past the daily cap gets a friendly 429", async () => {
  const env = makeEnv();
  let last;
  for (let i = 0; i <= PER_VISITOR_DAILY; i++) {
    last = await handleAsk(ask({ question: `Question number ${i}`, turnstileToken: "t" }), env, { fetchImpl: turnstileOk, cache: null, now: new Date("2026-12-15T12:00:00Z") });
  }
  assert.equal(last.status, 429);
  assert.match((await last.json()).error, /questions today/);
});

test("the cron embeds the corpus once, then only when it changes", async () => {
  const env = makeEnv();
  assert.equal(await ensureAskIndex(env, "https://azraelsmods.com"), "indexed");
  const stored = JSON.parse(env.STATS.map.get("ask:vectors"));
  assert.equal(stored.hash, "abc123");
  assert.equal(stored.dims, 3);
  assert.equal(await ensureAskIndex(env, "https://azraelsmods.com"), "current");
  assert.equal(await ensureAskIndex(makeEnv({ AI: undefined }), "https://azraelsmods.com"), "off");
});

// ---- the quick search's own logic ----

const index = [
  { n: "Zombie and Animal Bait", g: "7 Days to Die", gs: "7-days-to-die", u: "/7-days-to-die/zombie-and-animal-bait", c: "Gameplay", s: "", k: "bait" },
  { n: "Strata", g: "RimWorld", gs: "rimworld", u: "/rimworld/strata", c: "Base", s: "", k: "strata levels" },
];

test("quick search needs every word to match, so questions fall through to Ask", () => {
  assert.deepEqual(rankMods(index, "bait").map((hit) => hit.n), ["Zombie and Animal Bait"]);
  assert.deepEqual(rankMods(index, "how do I set up bait"), []);
  assert.deepEqual(rankMods(index, "  "), []);
});

test("answers render as paragraphs and lists of plain text", () => {
  assert.deepEqual(answerBlocks("**Hi** there.\n\n- one `a`\n- two\n\n## Head"), [{ text: "Hi there." }, { list: ["one a", "two"] }, { text: "Head" }]);
});
