import { armorClass } from "./armor.js";
import { ABILITIES, abilityMod, abilityTotals, effectiveHp, formatMod, maxHitPoints, presentCharacter } from "./character.js";
import { roll } from "./dice.js";
import { MARKS } from "./marks.js";
import { blankDeath, blankOrder, cleanDeath, cleanOrder, sortOrder } from "./order.js";
import { CR_XP, formatXp, rateEncounter } from "./encounter.js";
import { findLight, formatRemaining, lightCaption } from "./lights.js";
import { draw, drawScene, KIND_LABEL, sparkText } from "./oracle.js";
import { qrSvg } from "./qr.js";
import {
  featuredEvent,
  feedKind,
  heroInOrder,
  lightTone,
  naturalTag,
  partyLevels,
  passiveSummary,
  skilledSummary,
} from "./screen.js";
import { BASE_LIST, COUNTER_CAP, counterFor, findOffer, formatCoin, parseCoin, stallById, STALLS } from "./gear.js";
import { normalize } from "./store.js";
import { DM_NAME, createRoom, describeSetup, fetchRoom, normalizeCode, postBoard, postOrder, postTalk, setShop } from "./table.js";
import { bootLibrary } from "./dmlibrary.js";
import { bootCombat, combatRowBits, combatTableChanged, stepTurn } from "./dmcombat.js";
import { asksTableChanged, bootAsks, paintAsks } from "./dmasks.js";
import { glanceNodes, paintPacks } from "./dmparty.js";
import { bootRewards, paintRewards, rewardsTableChanged } from "./dmrewards.js";
import { bootStory, paintStoryRoom } from "./dmstory.js";
import { bootTable, paintTableModule } from "./dmtable.js";
import { bootMap, paintMapModule } from "./dmmap.js";
import { knownMonsters } from "./dmcombat.js";
import { monsterRows } from "./monsters.js";
import { paintTalk, paintTargets } from "./talk.js";
import { bootTextSize } from "./textsize.js";
import { registerOffline } from "./pwa.js";
import { h } from "./dom.js";

const WORDS = {
  trivial: "Trivial",
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
  deadly: "Deadly",
};

const FEED_LABEL = { all: "All", rolls: "Rolls", table: "The rest", secret: "Secret" };
const AWAY_MS = 20000;
const NOTE_CAP = 4000;
const NOTE_ROOMS = 20;

let code = "";
let dmToken = "";
let tableOrder = blankOrder();
let playerUrl = "";
let signature = "";
let openName = "";
let lastRoom = null;
let seenEvent = "";
let freshTimer = 0;
let shopFormCode = "";
let codeBig = false;

function clock(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

function soonestLight(lights) {
  if (!lights.length) return null;
  return [...lights].sort((a, b) => a.endsAt - b.endsAt)[0];
}

function feedRow(event) {
  const natural = naturalTag(event.summary);
  return h("article", { class: natural ? `feed-row ${natural}` : "feed-row" }, [
    h("p", { class: "feed-name" }, event.secret ? `${event.name} · secret` : event.name),
    h("p", { class: "feed-summary" }, event.summary),
    h("p", { class: "feed-time" }, clock(event.at)),
  ]);
}

function markChips(marks, tag = "p") {
  if (!marks.length) return null;
  return h(tag, { class: "mark-row" }, marks.map((mark) => h("span", {
    class: mark === "concentrating" ? "mark-chip is-concentrating" : "mark-chip",
  }, mark)));
}

function presence(player, tag = "p") {
  const away = Date.now() - player.seen > AWAY_MS;
  return h(tag, {
    class: away ? "away-flag is-away" : "away-flag",
    "data-seen": String(player.seen),
  }, away ? "Away" : "Here");
}

function lightLine(light, now, tag = "p", { seen = false, pausedAt = null } = {}) {
  const spec = findLight(light.kind);
  if (!spec) return null;
  const clock = pausedAt == null ? now : pausedAt;
  const remaining = light.endsAt - clock;
  const tone = lightTone(remaining);
  const toneClass = tone === "steady" ? "" : ` is-${tone}`;
  return h(tag, {
    class: `light-row${toneClass}`,
    "data-ends": String(light.endsAt),
    "data-paused": pausedAt == null ? "" : String(pausedAt),
  }, [
    `${spec.label} · ${lightCaption(spec, light.covered)}${seen ? " You still see." : ""} · `,
    h("span", { class: "dm-time" }, formatRemaining(remaining)),
  ]);
}

function diceBlock(history) {
  if (!history.length) return h("p", { class: "hint" }, "No rolls yet.");
  const [latest, ...rest] = history;
  const tag = latest.tag || "";
  return h("div", { class: "stack" }, [
    h("p", { class: tag ? `roll-total ${tag}` : "roll-total" }, String(latest.total)),
    h("p", {}, [
      latest.purpose ? `${latest.purpose} · ` : "",
      latest.formula,
      latest.detail ? ` · ${latest.detail}` : "",
      tag === "natural-20" ? " · Natural 20" : tag === "natural-1" ? " · Natural 1" : "",
    ].join("")),
    rest.length ? h("div", { class: "stack" }, rest.map((item) => h("p", { class: "hint" }, [
      item.purpose ? `${item.purpose}: ` : "",
      `${item.total} · ${item.formula}`,
      item.detail ? ` · ${item.detail}` : "",
      item.tag === "natural-20" ? " · Natural 20" : item.tag === "natural-1" ? " · Natural 1" : "",
    ].join("")))) : null,
  ]);
}

function orderBlock(combat) {
  const list = sortOrder(combat.combatants);
  if (!list.length) return h("p", { class: "hint" }, "No one is in the order.");
  const who = list.find((person) => person.id === combat.activeId);
  const started = combat.started || combat.round > 1;
  const round = started
    ? `Round ${combat.round}${who ? ` · ${who.name}'s turn` : ""}`
    : "The order has not started.";
  return h("div", { class: "stack" }, [
    h("p", { class: "hint" }, round),
    h("div", { class: "dm-order" }, list.map((person) => {
      const active = person.id === combat.activeId && started;
      const down = person.hp <= 0;
      const ac = person.ac == null ? "AC —" : `AC ${person.ac}`;
      return h("article", { class: `dm-person${active ? " is-active" : ""}${down ? " is-down" : ""}` }, [
        h("p", { class: "dm-init" }, String(person.init)),
        h("div", {}, [
          h("p", {}, person.name),
          markChips(person.marks),
        ]),
        h("p", { class: "vitals" }, `${person.hp}/${person.maxHp} · ${ac}${down ? " · Down" : ""}`),
      ]);
    })),
  ]);
}

function lightBlock(lights) {
  if (!lights.length) return h("p", { class: "hint" }, "No lights.");
  const now = Date.now();
  return h("div", { class: "stack" }, lights.map((light) => lightLine(light, now)));
}

function abilityRow(character) {
  const totals = abilityTotals(character);
  return h("div", { class: "score-row" }, ABILITIES.map((ability) => {
    const total = totals[ability.id];
    return h("p", { class: "score-cell" }, [
      h("strong", {}, ability.short),
      h("b", {}, String(total)),
      ` ${formatMod(abilityMod(total))}`,
    ]);
  }));
}

function characterBlock(character) {
  const view = presentCharacter(character);
  if (!view) return h("p", { class: "hint" }, "No character yet.");
  const skills = skilledSummary(character);
  return h("div", { class: "stack" }, [
    h("p", {}, view.title),
    h("p", { class: "hint" }, view.meta),
    abilityRow(character),
    h("p", {}, passiveSummary(character)),
    view.saves ? h("p", { class: "hint" }, `Saves: ${view.saves}.`) : null,
    view.hp ? h("p", {}, view.hp) : null,
    skills ? h("p", {}, skills) : null,
    view.coin ? h("p", {}, view.coin) : null,
    view.carried ? h("p", {}, view.carried) : null,
    view.languages ? h("p", { class: "hint" }, view.languages) : null,
    view.inspiration ? h("p", {}, "Inspiration") : null,
    view.spells ? h("p", {}, view.spells) : null,
    view.traits ? h("pre", { class: "dm-note" }, view.traits) : null,
  ]);
}

function seatCard(player) {
  const snapshot = normalize(player.snapshot);
  const view = presentCharacter(snapshot.character);
  const hero = heroInOrder(tableOrder.combatants, [snapshot.character.name, player.name]);
  const started = tableOrder.started || tableOrder.round > 1;
  const active = Boolean(hero && started && hero.id === tableOrder.activeId);
  const down = Boolean(hero && hero.hp <= 0);
  const open = player.name === openName;
  const now = Date.now();
  const light = soonestLight(snapshot.lights);
  const classes = ["seat-card"];
  if (open) classes.push("is-open");
  if (active) classes.push("is-active");
  if (down) classes.push("is-down");
  const vitals = hero
    ? `${hero.hp}/${hero.maxHp} · ${hero.ac == null ? "AC —" : `AC ${hero.ac}`} · Init ${hero.init}`
    : "";
  return h("button", {
    type: "button",
    class: classes.join(" "),
    "data-seat": player.name,
    "aria-pressed": open ? "true" : "false",
  }, [
    h("span", { class: "seat-top" }, [
      h("span", { class: "seat-name" }, player.name),
      presence(player, "span"),
    ]),
    h("span", { class: "hint" }, view ? view.title : "No character yet."),
    vitals ? h("span", { class: "vitals" }, vitals) : null,
    ...glanceNodes(player, hero),
    active ? h("span", { class: "their-turn" }, "Their turn") : null,
    down ? h("span", { class: "down-flag" }, "Down") : null,
    passiveSummary(snapshot.character) ? h("span", {}, passiveSummary(snapshot.character)) : null,
    hero ? markChips(hero.marks, "span") : null,
    hero?.exhaustion ? h("span", { class: "hint" }, `Exhaustion ${hero.exhaustion}`) : null,
    light ? lightLine(light, now, "span", {
      seen: Boolean(view?.meta?.includes("darkvision")),
      pausedAt: snapshot.lightsPausedAt,
    }) : null,
    h("span", { class: "hint" }, `Set for ${describeSetup(snapshot.dice, player.intent)}`),
  ]);
}

function dossier(player, events) {
  const snapshot = normalize(player.snapshot);
  const latest = events.find((event) => event.name === player.name);
  return h("article", {}, [
    h("header", { class: "player-head" }, [
      h("h2", {}, player.name),
      presence(player),
    ]),
    h("p", {}, `Ready to roll ${describeSetup(snapshot.dice, player.intent)}`),
    latest ? h("p", { class: "hint" }, latest.summary) : null,
    h("section", { class: "board-block" }, [
      h("h3", {}, "Character"),
      characterBlock(snapshot.character),
    ]),
    h("section", { class: "board-block" }, [
      h("h3", {}, "Dice"),
      diceBlock(snapshot.dice.history),
    ]),
    h("section", { class: "board-block" }, [
      h("h3", {}, "Order"),
      orderBlock(tableOrder),
    ]),
    h("section", { class: "board-block" }, [
      h("h3", {}, "Light"),
      lightBlock(snapshot.lights),
    ]),
    h("section", { class: "board-block" }, [
      h("h3", {}, "Scratch"),
      h("pre", { class: "dm-note" }, snapshot.notes || "No notes."),
    ]),
  ]);
}

const DM_KEY = "lantern.dm.v1";

function blankPrep() {
  return {
    sparks: [],
    levels: "1, 1, 1, 1",
    groups: [{ id: crypto.randomUUID(), name: "", count: 1, cr: "1/4" }],
    notes: "",
  };
}

function blankTools() {
  return {
    feed: "all",
    secrets: {},
    tables: {},
    legacy: null,
    legacyUsed: false,
  };
}

function cleanGroup(group) {
  if (!group || typeof group !== "object") return null;
  const cr = CR_XP.some(([id]) => id === group.cr) ? group.cr : "0";
  const count = Number(group.count);
  const name = typeof group.name === "string" ? group.name.slice(0, 80) : "";
  return {
    id: typeof group.id === "string" && group.id ? group.id.slice(0, 80) : crypto.randomUUID(),
    name,
    count: Number.isInteger(count) ? Math.min(40, Math.max(1, count)) : 1,
    cr,
  };
}

function cleanNotes(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const notes = {};
  for (const [room, text] of Object.entries(raw).slice(-NOTE_ROOMS)) {
    const key = normalizeCode(room);
    if (key.length < 4 || typeof text !== "string") continue;
    notes[key] = text.slice(0, NOTE_CAP);
  }
  return notes;
}

function cleanPrep(raw) {
  const prep = blankPrep();
  if (!raw || typeof raw !== "object") return prep;
  prep.sparks = Array.isArray(raw.sparks) ? raw.sparks.slice(0, 8) : [];
  prep.levels = typeof raw.levels === "string" ? raw.levels.slice(0, 80) : prep.levels;
  const groups = Array.isArray(raw.groups) ? raw.groups.map(cleanGroup).filter(Boolean).slice(0, 12) : [];
  if (groups.length) prep.groups = groups;
  prep.notes = typeof raw.notes === "string" ? raw.notes.slice(0, NOTE_CAP) : "";
  return prep;
}

function loadTools() {
  try {
    const raw = JSON.parse(localStorage.getItem(DM_KEY) || "null");
    if (!raw || typeof raw !== "object") return blankTools();
    const feed = raw.feed === "rolls" || raw.feed === "table" ? raw.feed : "all";
    const secrets = {};
    if (raw.secrets && typeof raw.secrets === "object") {
      for (const [room, token] of Object.entries(raw.secrets)) {
        const key = normalizeCode(room);
        if (key.length === 4 && typeof token === "string" && /^[a-f0-9]{32}$/.test(token)) secrets[key] = token;
      }
    }
    const tables = {};
    if (raw.tables && typeof raw.tables === "object") {
      for (const [room, prep] of Object.entries(raw.tables)) {
        const key = normalizeCode(room);
        if (key.length === 4) tables[key] = cleanPrep(prep);
      }
    }
    if (!raw.tables && raw.notes) {
      for (const [room, text] of Object.entries(cleanNotes(raw.notes))) {
        tables[room] = { ...blankPrep(), notes: text };
      }
    }
    const legacyGroups = Array.isArray(raw.groups) ? raw.groups.map(cleanGroup).filter(Boolean).slice(0, 12) : [];
    const legacy = raw.tables ? null : {
      sparks: Array.isArray(raw.sparks) ? raw.sparks.slice(0, 8) : [],
      levels: typeof raw.levels === "string" ? raw.levels.slice(0, 80) : "1, 1, 1, 1",
      groups: legacyGroups,
    };
    return {
      feed,
      secrets,
      tables,
      legacy,
      legacyUsed: raw.legacyUsed === true,
    };
  } catch {
    return blankTools();
  }
}

let tools = loadTools();

function saveTools() {
  localStorage.setItem(DM_KEY, JSON.stringify(tools));
}

function prep() {
  if (!code) return blankPrep();
  if (!tools.tables[code]) {
    const next = blankPrep();
    if (tools.legacy && !tools.legacyUsed) {
      next.sparks = tools.legacy.sparks || [];
      next.levels = tools.legacy.levels || next.levels;
      if (tools.legacy.groups?.length) next.groups = tools.legacy.groups;
      tools.legacyUsed = true;
      tools.legacy = null;
    }
    const tables = { ...tools.tables, [code]: next };
    const keys = Object.keys(tables);
    while (keys.length > NOTE_ROOMS) delete tables[keys.shift()];
    tools.tables = tables;
    saveTools();
  }
  return tools.tables[code];
}

function rememberPrep() {
  if (!code) return;
  tools.tables = { ...tools.tables, [code]: prep() };
  saveTools();
}

function rememberNotes(text) {
  if (!code) return;
  prep().notes = text.slice(0, NOTE_CAP);
  rememberPrep();
}

function partyLevelText(players) {
  const levels = partyLevels(players.map((player) => normalize(player.snapshot).character));
  return levels.join(", ");
}

function creaturePhrase(groups) {
  return groups
    .filter((group) => group.name.trim())
    .map((group) => `${group.count} ${group.name.trim()}`)
    .join(", ");
}

function renderDmSpark() {
  const mount = document.getElementById("dm-spark");
  if (!mount) return;
  if (!prep().sparks.length) {
    mount.replaceChildren(h("p", { class: "empty" }, "Draw a prompt when the room goes quiet."));
    return;
  }
  mount.replaceChildren(...prep().sparks.map((spark) => h("article", { class: "summary" }, [
    h("p", { class: "sheet-title" }, spark.title || KIND_LABEL[spark.kind] || "Prompt"),
    h("p", {}, sparkText(spark)),
  ])));
}

function renderDmGroups() {
  const mount = document.getElementById("dm-groups");
  if (!mount) return;
  mount.replaceChildren(...prep().groups.map((group) => h("div", { class: "gear-row" }, [
    h("input", {
      type: "text",
      "data-dm-field": "name",
      "data-id": group.id,
      value: group.name,
      maxlength: "80",
      placeholder: "Creature",
      "aria-label": "Creature name",
    }),
    h("input", {
      type: "number",
      "data-dm-field": "count",
      "data-id": group.id,
      value: String(group.count),
      min: "1",
      max: "40",
      "aria-label": "How many",
    }),
    h("select", { "data-dm-field": "cr", "data-id": group.id, "aria-label": "Challenge rating" }, CR_XP.map(([id, xp]) => (
      h("option", { value: id, selected: id === group.cr ? true : null }, `CR ${id} · ${formatXp(xp)}`)
    ))),
    h("button", { type: "button", class: "text-btn", "data-dm": "remove-group", "data-id": group.id }, "Remove"),
  ])));
}

function renderDmThreat() {
  const mount = document.getElementById("dm-threat");
  if (!mount) return;
  const levels = String(prep().levels || "")
    .split(/[^0-9]+/)
    .map((part) => Number(part))
    .filter((level) => Number.isInteger(level) && level >= 1 && level <= 30)
    .slice(0, 12);
  const groups = prep().groups.map((group) => ({ count: group.count, xp: CR_XP.find(([id]) => id === group.cr)?.[1] ?? 10 }));
  const result = rateEncounter({ levels, groups });
  const verdict = result.rating ? WORDS[result.rating] : "Add the party's levels.";
  const named = creaturePhrase(prep().groups);
  const math = result.monsterCount
    ? `${formatXp(result.adjusted)} adjusted XP · ${formatXp(result.raw)} × ${result.multiplier}`
    : "No creatures yet.";
  const easy = result.thresholds.size
    ? `Easy ${formatXp(result.thresholds.easy)} · Medium ${formatXp(result.thresholds.medium)} · Hard ${formatXp(result.thresholds.hard)} · Deadly ${formatXp(result.thresholds.deadly)}`
    : "";
  mount.replaceChildren(...[
    h("p", { class: "threat-verdict", "data-rating": result.rating || "" }, verdict),
    named ? h("p", {}, named) : null,
    h("p", {}, math),
    easy ? h("p", { class: "hint" }, easy) : null,
  ].filter(Boolean));
}

function paintPartyLevels(players) {
  const hint = document.getElementById("party-level-hint");
  const button = document.getElementById("use-party");
  if (!hint || !button) return;
  const text = partyLevelText(players);
  if (!text) {
    hint.textContent = "No finished sheets at the table yet.";
    button.hidden = true;
    return;
  }
  hint.textContent = `Seated heroes: level ${text}.`;
  button.hidden = false;
  button.dataset.levels = text;
}

function paintFeedFilter(counts) {
  for (const button of document.querySelectorAll("[data-feed]")) {
    const kind = button.dataset.feed;
    button.setAttribute("aria-pressed", kind === tools.feed ? "true" : "false");
    if (counts && Object.hasOwn(counts, kind)) button.textContent = `${FEED_LABEL[kind]} · ${counts[kind]}`;
  }
}

function paintNotes() {
  const notes = document.getElementById("dm-notes");
  if (!notes || document.activeElement === notes) return;
  notes.value = prep().notes || "";
}

function paintTools() {
  const levels = document.getElementById("dm-levels");
  if (levels && document.activeElement !== levels) levels.value = prep().levels;
  renderDmSpark();
  renderDmGroups();
  renderDmThreat();
  paintFeedFilter();
  paintNotes();
}

function onDmClick(event) {
  const button = event.target.closest("[data-dm]");
  if (!button) return;
  const kind = button.dataset.dm;
  if (kind === "draw") {
    prep().sparks.unshift(draw(button.dataset.kind));
    prep().sparks = prep().sparks.slice(0, 8);
  } else if (kind === "scene") {
    prep().sparks.unshift(drawScene());
    prep().sparks = prep().sparks.slice(0, 8);
  } else if (kind === "add-group") {
    prep().groups.push({ id: crypto.randomUUID(), name: "", count: 1, cr: "1/4" });
  } else if (kind === "remove-group") {
    prep().groups = prep().groups.filter((group) => group.id !== button.dataset.id);
    if (!prep().groups.length) prep().groups.push({ id: crypto.randomUUID(), name: "", count: 1, cr: "0" });
  } else return;
  saveTools();
  paintTools();
}

function onDmInput(event) {
  const target = event.target;
  if (target.id === "dm-levels") {
    prep().levels = target.value.slice(0, 80);
    saveTools();
    renderDmThreat();
    return;
  }
  const group = prep().groups.find((item) => item.id === target.dataset.id);
  const field = target.dataset.dmField;
  if (!field || !group) return;
  if (field === "name") group.name = target.value.slice(0, 80);
  else if (field === "count") {
    const count = Number(target.value);
    if (Number.isInteger(count)) group.count = Math.min(40, Math.max(1, count));
  } else if (field === "cr") group.cr = target.value;
  saveTools();
  renderDmThreat();
}

function paintDmModules() {
  for (const button of document.querySelectorAll("[data-module]")) {
    const dialog = document.getElementById(`module-${button.dataset.module}`);
    button.setAttribute("aria-expanded", dialog?.open ? "true" : "false");
  }
}

function openDmModule(name) {
  const dialog = document.getElementById(`module-${name}`);
  if (!dialog) return;
  if (dialog.open) {
    dialog.close();
    return;
  }
  for (const other of document.querySelectorAll("dialog.module-dialog")) {
    if (other !== dialog && other.open) other.close();
  }
  dialog.showModal();
  if (name === "order") renderDmOrder();
  paintDmModules();
}

function bootTools() {
  for (const id of ["module-spark", "module-threat"]) {
    const root = document.getElementById(id);
    if (!root) continue;
    root.addEventListener("click", onDmClick);
    root.addEventListener("input", onDmInput);
    root.addEventListener("change", onDmInput);
  }
  document.querySelector(".module-bar")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-module]");
    if (button) openDmModule(button.dataset.module);
  });
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-close-module]");
    if (button) button.closest("dialog")?.close();
  });
  for (const dialog of document.querySelectorAll("dialog.module-dialog")) {
    dialog.addEventListener("close", paintDmModules);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
  document.getElementById("use-party")?.addEventListener("click", () => {
    const text = document.getElementById("use-party").dataset.levels || "";
    if (!text) return;
    prep().levels = text;
    saveTools();
    const levels = document.getElementById("dm-levels");
    if (levels) levels.value = text;
    renderDmThreat();
  });
  document.getElementById("dm-notes")?.addEventListener("input", (event) => {
    rememberNotes(event.target.value);
  });
  bootLibrary({
    addGroup(monster) {
      const groups = prep().groups;
      const found = groups.find((group) => group.name === monster.name && group.cr === monster.cr);
      if (found) found.count = Math.min(40, found.count + 1);
      else groups.push(cleanGroup({ name: monster.name, count: 1, cr: monster.cr }));
      saveTools();
      renderDmThreat();
    },
    async addToOrder(monster) {
      if (!code || !dmToken) throw new Error("Open a table first.");
      const bonus = Math.floor((monster.scores.dex - 10) / 2);
      const rolled = roll({ count: 1, sides: 20, modifier: bonus });
      const same = tableOrder.combatants.filter((person) => person.name.startsWith(monster.name)).length;
      const sequence = tableOrder.combatants.reduce((max, person) => Math.max(max, person.order), 0) + 1;
      tableOrder.combatants.push({
        id: crypto.randomUUID(),
        name: same ? `${monster.name} ${same + 1}` : monster.name,
        seat: "",
        init: rolled.total,
        bonus,
        die: rolled.kept[0],
        hp: monster.hp,
        maxHp: monster.hp,
        ac: monster.ac,
        marks: [],
        exhaustion: 0,
        death: blankDeath(),
        order: sequence,
      });
      await saveOrder();
    },
    async stashPut(item) {
      if (!code || !dmToken) throw new Error("Open a table first.");
      await postBoard(code, { op: "stash-put", name: item.name, qty: 1 }, dmToken);
    },
  });
  paintTools();
}

function filteredEvents(events) {
  if (tools.feed === "rolls") return events.filter((event) => feedKind(event.summary) === "roll");
  if (tools.feed === "table") return events.filter((event) => feedKind(event.summary) !== "roll");
  if (tools.feed === "secret") return events.filter((event) => event.secret);
  return events;
}

function emptyFeed() {
  if (tools.feed === "rolls") return "No rolls yet.";
  if (tools.feed === "table") return "No other news yet.";
  if (tools.feed === "secret") return "No secret rolls yet.";
  return "Nothing has happened since this table opened.";
}

function paintLatest(events) {
  const node = document.getElementById("latest-call");
  if (!node) return;
  const event = featuredEvent(events);
  if (!event) {
    node.hidden = true;
    seenEvent = "";
    return;
  }
  node.hidden = false;
  if (event.id === seenEvent) return;
  seenEvent = event.id;
  const tag = naturalTag(event.summary);
  const base = `latest-call${tag ? ` ${tag}` : ""}`;
  node.className = `${base} is-fresh`;
  clearTimeout(freshTimer);
  freshTimer = setTimeout(() => { node.className = base; }, 2500);
  const kicker = feedKind(event.summary) === "roll" ? "Last roll" : "Just now";
  node.replaceChildren(
    h("p", { class: "latest-kicker" }, kicker),
    h("p", { class: "latest-line" }, [
      h("strong", {}, event.name),
      ` ${event.summary}`,
    ]),
  );
}

function renderRoom(room) {
  lastRoom = room;
  const names = room.players.map((player) => player.name);
  if (!names.includes(openName)) openName = names[0] || "";
  const focusSeat = document.activeElement?.dataset?.seat || "";
  const feed = document.getElementById("dm-feed");
  const scroll = feed.scrollTop;
  const counts = {
    all: room.events.length,
    rolls: room.events.filter((event) => feedKind(event.summary) === "roll").length,
    table: room.events.filter((event) => feedKind(event.summary) !== "roll").length,
    secret: room.events.filter((event) => event.secret).length,
  };
  const shown = filteredEvents(room.events);
  document.getElementById("feed-list").replaceChildren(
    ...(shown.length ? shown.map(feedRow) : [h("p", { class: "hint" }, emptyFeed())]),
  );
  paintFeedFilter(counts);
  const strip = document.getElementById("party-strip");
  strip.replaceChildren(...(room.players.length
    ? room.players.map(seatCard)
    : [h("p", { class: "empty" }, "No one has joined. Read them the code.")]));
  const chosen = room.players.find((player) => player.name === openName);
  const dossierMount = document.getElementById("dm-dossier");
  if (!chosen) dossierMount.hidden = true;
  else {
    dossierMount.hidden = false;
    dossierMount.replaceChildren(dossier(chosen, room.events));
  }
  feed.scrollTop = scroll;
  paintLatest(room.events);
  paintPartyLevels(room.players);
  paintCodeSize(room.players.length);
  if (focusSeat) document.querySelector(`[data-seat="${CSS.escape(focusSeat)}"]`)?.focus({ preventScroll: true });
  tickTimes();
}

function paintCodeSize(seated) {
  const box = document.getElementById("dm-command");
  const toggle = document.getElementById("toggle-code");
  if (!box || !toggle) return;
  const compact = seated > 0 && !codeBig;
  box.classList.toggle("is-compact", compact);
  toggle.hidden = seated === 0;
  toggle.textContent = compact ? "Show the code big" : "Shrink the code";
}

function tickTimes() {
  const now = Date.now();
  for (const node of document.querySelectorAll("[data-ends]")) {
    const clock = node.dataset.paused ? Number(node.dataset.paused) : now;
    const remaining = Number(node.dataset.ends) - clock;
    const time = node.querySelector(".dm-time");
    if (time) time.textContent = formatRemaining(remaining);
    const tone = lightTone(remaining);
    node.classList.toggle("is-low", tone === "low");
    node.classList.toggle("is-out", tone === "out");
  }
  let here = 0;
  let away = 0;
  for (const node of document.querySelectorAll("[data-seen]")) {
    const isAway = now - Number(node.dataset.seen) > AWAY_MS;
    node.textContent = isAway ? "Away" : "Here";
    node.classList.toggle("is-away", isAway);
    if (node.closest(".seat-card")) {
      if (isAway) away += 1;
      else here += 1;
    }
  }
  const count = document.getElementById("dm-count");
  if (!count) return;
  const seated = here + away;
  count.textContent = seated ? (away ? `${here} here · ${away} away` : `${here} here`) : "";
}

function setStatus(message) {
  const status = document.getElementById("dm-status");
  if (status) status.textContent = message;
}

async function copyText(text, button) {
  const previous = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-1000px";
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  button.textContent = "Copied";
  setTimeout(() => { button.textContent = previous; }, 1200);
}

function goodRow(good) {
  return h("div", { class: "shop-good" }, [
    h("label", {}, [
      h("input", { type: "checkbox", "data-good": good.id, checked: good.on !== false }),
      h("span", {}, good.name),
    ]),
    h("input", {
      type: "text",
      "data-price": good.id,
      value: formatCoin(good.cp),
      "aria-label": `Price for ${good.name}`,
      spellcheck: "false",
    }),
  ]);
}

function paintGoods(goods) {
  document.getElementById("shop-goods").replaceChildren(...goods.map(goodRow));
  paintBaseList();
}

function counterIds() {
  return new Set([...document.querySelectorAll("[data-good]")].map((box) => box.dataset.good));
}

function paintBaseList() {
  const mount = document.getElementById("base-list");
  if (!mount) return;
  const query = (document.getElementById("base-find")?.value || "").trim().toLowerCase();
  const onCounter = counterIds();
  const blocks = [];
  for (const group of BASE_LIST) {
    const items = group.items.filter((item) => !query || item.name.toLowerCase().includes(query));
    if (!items.length) continue;
    blocks.push(h("h3", { class: "base-group" }, group.name));
    for (const item of items) {
      const added = onCounter.has(item.id);
      blocks.push(h("div", { class: "base-row" }, [
        h("span", {}, item.name),
        h("span", { class: "hint" }, formatCoin(item.cp)),
        added
          ? h("span", { class: "hint" }, "On the counter")
          : h("button", { type: "button", class: "btn", "data-add-base": item.id }, "Add"),
      ]));
    }
  }
  mount.replaceChildren(...(blocks.length
    ? blocks
    : [h("p", { class: "hint" }, "Nothing in the base list matches.")]));
}

function addBaseItem(id) {
  if (counterIds().has(id)) return;
  const checked = document.querySelectorAll("[data-good]:checked").length;
  if (checked >= COUNTER_CAP) {
    setStatus(`This counter holds ${COUNTER_CAP} lines.`);
    return;
  }
  const offer = findOffer(id);
  if (!offer) return;
  const row = goodRow({ ...offer, on: true });
  document.getElementById("shop-goods").append(row);
  row.scrollIntoView({ block: "nearest" });
  paintBaseList();
  setStatus(`${offer.name} is on this counter.`);
}

function fillShopForm(shop) {
  const select = document.getElementById("shop-stall");
  select.replaceChildren(...STALLS.map((stall) => h("option", { value: stall.id }, stall.name)));
  const published = shop && typeof shop === "object" ? shop : null;
  const stallId = published?.stall && stallById(published.stall) ? published.stall : "market";
  select.value = stallId;
  const base = counterFor(stallId);
  const priced = new Map((published?.goods || []).map((good) => [good.id, good]));
  const usePublished = Boolean(published && Array.isArray(published.goods));
  document.getElementById("shop-name").value = published?.name || base.name;
  document.getElementById("shop-hint").textContent = stallById(stallId).hint;
  const rows = base.goods.map((good) => {
    const saved = priced.get(good.id);
    return {
      ...good,
      cp: saved ? saved.cp : good.cp,
      on: usePublished ? Boolean(saved) : true,
    };
  });
  const have = new Set(rows.map((good) => good.id));
  if (usePublished) {
    for (const good of published.goods) {
      if (!good || have.has(good.id)) continue;
      const offer = findOffer(good.id);
      if (!offer) continue;
      rows.push({
        id: offer.id,
        name: offer.name,
        cp: Number.isInteger(good.cp) ? good.cp : offer.cp,
        service: offer.service === true,
        on: true,
      });
      have.add(offer.id);
    }
  }
  paintGoods(rows);
}

function ensureShopForm(room) {
  const editing = document.getElementById("dm-shop-panel")?.contains(document.activeElement);
  if (shopFormCode !== code && !editing) {
    shopFormCode = code;
    fillShopForm(room.shop);
  }
}

function paintShopLive(room) {
  const shop = room.shop;
  const open = shop !== false && (typeof shop !== "object" || shop.open !== false);
  const name = shop && typeof shop === "object" && shop.name ? shop.name : "the market";
  const live = document.getElementById("shop-live");
  if (live) live.textContent = open ? `Players see ${name}.` : "The shop is closed.";
  const summary = document.getElementById("shop-summary");
  if (summary) summary.textContent = open ? `· open, ${name}` : "· closed";
  const box = document.getElementById("dm-shop");
  if (box && document.activeElement !== box) box.checked = open;
}

function readCounter(open) {
  const stall = document.getElementById("shop-stall").value;
  const known = stallById(stall);
  const goods = [];
  for (const box of document.querySelectorAll("[data-good]")) {
    if (!box.checked) continue;
    const offer = findOffer(box.dataset.good);
    if (!offer) continue;
    const price = document.querySelector(`[data-price="${CSS.escape(offer.id)}"]`);
    const cp = parseCoin(price?.value);
    goods.push({
      id: offer.id,
      name: offer.name,
      cp: cp == null ? offer.cp : cp,
      service: offer.service === true,
    });
  }
  return {
    open,
    stall,
    name: document.getElementById("shop-name").value.trim() || known?.name || "Shop",
    goods,
    deals: readDeals(),
  };
}

function readDeals() {
  const deals = {};
  for (const input of document.querySelectorAll("[data-deal]")) {
    const value = Number(input.value);
    if (Number.isInteger(value) && value !== 0 && value >= -50 && value <= 100) deals[input.dataset.deal] = value;
  }
  return deals;
}

function paintDeals(room) {
  const mount = document.getElementById("shop-deals");
  if (!mount || mount.contains(document.activeElement)) return;
  const deals = room.shop && typeof room.shop === "object" ? room.shop.deals || {} : {};
  const typed = readDeals();
  mount.replaceChildren(...(room.players.length ? room.players.map((player) => h("label", {}, [
    player.name,
    h("input", {
      type: "number", min: "-50", max: "100", step: "5", inputmode: "numeric",
      value: String(typed[player.name] ?? deals[player.name] ?? 0),
      "data-deal": player.name,
    }),
  ])) : [h("p", { class: "empty" }, "No one is seated.")]));
}

async function publishCounter(open) {
  if (!code) return;
  try {
    await setShop(code, readCounter(open), dmToken);
    signature = "";
    const box = document.getElementById("dm-shop");
    if (box) box.checked = open;
    setStatus(open ? "That shop is open." : "The counter is closed.");
    await poll();
  } catch (error) {
    setStatus(error.message);
  }
}

async function poll() {
  if (!code) return;
  let room;
  try {
    room = await fetchRoom(code, dmToken);
  } catch (error) {
    setStatus(error.message);
    return;
  }
  if (!room) {
    setStatus("No table with that code.");
    return;
  }
  if (room.locked) {
    setStatus("That secret does not open this table.");
    return;
  }
  tableOrder = cleanOrder(room.order);
  if (document.getElementById("module-order")?.open && document.activeElement?.closest("#module-order")) {
    // Keep the row the DM is editing.
  } else if (document.getElementById("module-order")?.open) {
    renderDmOrder();
  }
  setStatus("");
  const xcard = document.getElementById("dm-xcard");
  if (xcard) xcard.hidden = !room.board?.xcard;
  paintShopLive(room);
  ensureShopForm(room);
  const next = JSON.stringify(room);
  if (next === signature) return;
  signature = next;
  renderRoom(room);
  paintMapModule(room);
  paintAsks(room);
  paintPacks(room);
  paintRewards(room);
  paintStoryRoom(room);
  paintTableModule(room);
  paintDeals(room);
  paintTalk(document.getElementById("dm-talk-log"), room.messages || [], { colors: playerColors(room.players) });
  paintTargets(
    document.getElementById("dm-talk-to"),
    (room.players || []).map((player) => player.name),
    DM_NAME,
  );
}

function playerColors(players) {
  const colors = {};
  for (const player of players || []) {
    const color = player.snapshot?.character?.extras?.color;
    if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) colors[player.name] = color;
  }
  return colors;
}

async function clearXcard() {
  if (!code || !dmToken) return;
  try {
    await postBoard(code, { op: "xcard-clear" }, dmToken);
    document.getElementById("dm-xcard").hidden = true;
  } catch (error) {
    setStatus(error.message);
  }
}

function chooseSeat(name) {
  if (!lastRoom || !lastRoom.players.some((player) => player.name === name)) return;
  openName = name;
  renderRoom(lastRoom);
  document.getElementById("dm-dossier")?.scrollIntoView({ block: "nearest" });
}

function cycleSeat(step) {
  if (!lastRoom?.players.length) return;
  const names = lastRoom.players.map((player) => player.name);
  const index = Math.max(0, names.indexOf(openName));
  chooseSeat(names[(index + step + names.length) % names.length]);
}

function dmOrderRow(person, active) {
  const death = cleanDeath(person.death);
  const pip = (kind, index) => {
    const on = (kind === "success" ? death.success : death.failure) > index;
    return h("button", {
      type: "button",
      class: `pip${on ? " is-on" : ""}${kind === "failure" ? " is-fail" : ""}`,
      "data-order-pip": kind,
      "data-id": person.id,
      "data-index": String(index),
      "aria-pressed": on ? "true" : "false",
    });
  };
  return h("article", { class: active ? "combatant is-active" : "combatant" }, [
    h("p", {}, `${person.name} · init ${person.init} · ${person.hp}/${person.maxHp} · AC ${person.ac ?? "—"}`),
    h("div", { class: "turn-actions" }, [
      h("button", { type: "button", class: "btn", "data-order-hp": "-1", "data-id": person.id }, "−1"),
      h("button", { type: "button", class: "btn", "data-order-hp": "1", "data-id": person.id }, "+1"),
      h("button", { type: "button", class: "text-btn", "data-order-remove": person.id }, "Remove"),
    ]),
    h("label", {}, [
      "Exhaustion",
      h("input", {
        type: "number",
        min: "0",
        max: "6",
        value: String(person.exhaustion || 0),
        "data-order-exhaustion": person.id,
      }),
    ]),
    h("div", { class: "mark-grid" }, MARKS.map((mark) => h("label", {}, [
      h("input", {
        type: "checkbox",
        "data-order-mark": mark,
        "data-id": person.id,
        checked: person.marks.includes(mark) ? "checked" : null,
      }),
      mark,
    ]))),
    person.hp <= 0 ? h("div", { class: "death-pips" }, [
      death.stable ? h("span", { class: "stable-flag" }, "Stable") : h("span", { class: "down-flag" }, "Down"),
      ...[0, 1, 2].map((index) => pip("success", index)),
      ...[0, 1, 2].map((index) => pip("failure", index)),
    ]) : null,
    ...combatRowBits(person),
  ]);
}

function renderDmOrder() {
  const mount = document.getElementById("dm-order-list");
  if (!mount) return;
  const list = sortOrder(tableOrder.combatants);
  const banner = document.getElementById("dm-turn-banner");
  const active = tableOrder.started ? list.find((person) => person.id === tableOrder.activeId) : null;
  if (banner) banner.textContent = active ? `${active.name} · round ${tableOrder.round}` : "The round has not started";
  mount.replaceChildren(...(list.length
    ? list.map((person) => dmOrderRow(person, person.id === tableOrder.activeId))
    : [h("p", { class: "empty" }, "No one is in the order.")]));
}

async function saveOrder() {
  if (!code || !dmToken) return;
  tableOrder = cleanOrder(tableOrder);
  const result = await postOrder(code, tableOrder, dmToken);
  tableOrder = cleanOrder(result.order || tableOrder);
  signature = "";
  renderDmOrder();
  await poll();
}

async function seatParty() {
  if (!lastRoom) return;
  const existing = new Set(tableOrder.combatants.map((person) => person.name.toLowerCase()));
  let sequence = tableOrder.combatants.reduce((max, person) => Math.max(max, person.order), 0);
  for (const player of lastRoom.players) {
    const character = normalize(player.snapshot).character;
    const name = (character?.name || player.name || "").trim();
    if (!name || existing.has(name.toLowerCase())) continue;
    const bonus = abilityMod(abilityTotals(character).dex);
    const rolled = roll({ count: 1, sides: 20, modifier: bonus });
    const hp = effectiveHp(character) ?? 10;
    sequence += 1;
    tableOrder.combatants.push({
      id: crypto.randomUUID(),
      name,
      seat: player.name,
      init: rolled.total,
      bonus,
      die: rolled.kept[0],
      hp,
      maxHp: maxHitPoints(character) || Math.max(hp, 1),
      ac: armorClass(character),
      marks: [],
      exhaustion: 0,
      death: blankDeath(),
      order: sequence,
    });
    existing.add(name.toLowerCase());
  }
  await saveOrder();
}

function dmStep(direction) {
  stepTurn(direction);
}

function showTable(next, token = "") {
  code = normalizeCode(next);
  dmToken = token || tools.secrets[code] || "";
  if (dmToken) {
    tools.secrets = { ...tools.secrets, [code]: dmToken };
    saveTools();
  }
  signature = "";
  seenEvent = "";
  openName = "";
  shopFormCode = "";
  const secret = document.getElementById("room-secret");
  if (secret) secret.textContent = dmToken ? `DM secret ${dmToken}` : "This browser does not have the DM secret.";
  const url = new URL(location.href);
  url.searchParams.set("room", code);
  history.replaceState(null, "", url);
  document.getElementById("gate").hidden = true;
  document.getElementById("dm-main").hidden = false;
  document.getElementById("room-code").textContent = code;
  const link = document.getElementById("player-link");
  playerUrl = `${location.origin}/player.html?room=${code}`;
  link.href = playerUrl;
  link.textContent = playerUrl;
  const qr = document.getElementById("room-qr");
  if (qr) {
    qr.replaceChildren();
    try { qr.append(qrSvg(playerUrl)); } catch { /* the link under the code still joins the table */ }
  }
  paintNotes();
  combatTableChanged();
  asksTableChanged();
  rewardsTableChanged();
  void poll();
}

function boot() {
  bootTextSize(document.getElementById("text-size"));
  registerOffline();
  document.getElementById("toggle-code")?.addEventListener("click", () => {
    codeBig = !codeBig;
    paintCodeSize(lastRoom?.players.length || 0);
  });
  document.getElementById("open-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const status = document.getElementById("gate-status");
    try {
      const room = await createRoom();
      showTable(room.code, room.dmToken);
    } catch (error) {
      status.textContent = error.message;
    }
  });
  document.getElementById("watch-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const next = normalizeCode(document.getElementById("watch-code").value);
    const secret = document.getElementById("watch-secret").value.trim();
    if (next.length < 4) {
      document.getElementById("gate-status").textContent = "Table codes are four characters.";
      return;
    }
    if (!/^[a-f0-9]{32}$/.test(secret) && !tools.secrets[next]) {
      document.getElementById("gate-status").textContent = "Paste the DM secret from the screen that opened the table.";
      return;
    }
    showTable(next, /^[a-f0-9]{32}$/.test(secret) ? secret : "");
  });
  const refresh = async () => {
    signature = "";
    await poll();
  };
  document.getElementById("module-packs")?.addEventListener("toggle", () => paintPacks(lastRoom));
  document.getElementById("dm-pack-search")?.addEventListener("input", () => paintPacks(lastRoom));
  bootTable({
    code: () => code,
    token: () => dmToken,
    room: () => lastRoom,
    status: setStatus,
    refresh,
    prep: () => prep(),
    setPrep(next) {
      if (!code) throw new Error("Open a table first, then open the notebook.");
      Object.assign(prep(), cleanPrep(next));
      saveTools();
      paintTools();
    },
    openModule: (name) => {
      if (!document.getElementById(`module-${name}`)?.open) openDmModule(name);
    },
    setFeed(name) {
      tools.feed = ["rolls", "table", "secret"].includes(name) ? name : "all";
      saveTools();
      if (lastRoom) renderRoom(lastRoom);
    },
  });
  bootRewards({ code: () => code, token: () => dmToken, room: () => lastRoom, status: setStatus, refresh });
  bootMap({ code: () => code, token: () => dmToken, room: () => lastRoom, order: () => tableOrder });
  bootStory({
    code: () => code,
    token: () => dmToken,
    room: () => lastRoom,
    status: setStatus,
    refresh,
    async addToOrder(name, count) {
      if (!code || !dmToken) throw new Error("Open a table first.");
      const monster = knownMonsters().find((item) => item.name.toLowerCase() === name.toLowerCase());
      if (!monster) throw new Error(`${name} is not in the Library or the quick list.`);
      tableOrder.combatants.push(...monsterRows(monster, { count, existing: tableOrder.combatants, rollD20: () => roll({ count: 1, sides: 20 }).kept[0] }));
      await saveOrder();
    },
    addGroup(name, count) {
      const monster = knownMonsters().find((item) => item.name.toLowerCase() === name.toLowerCase());
      prep().groups.push(cleanGroup({ name, count, cr: monster?.cr || "1" }));
      saveTools();
      renderDmThreat();
    },
  });
  bootAsks({
    code: () => code,
    token: () => dmToken,
    order: () => tableOrder,
    status: setStatus,
    async refresh() {
      signature = "";
      await poll();
    },
  });
  document.getElementById("dm-talk-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!code) return;
    const field = document.getElementById("dm-talk-text");
    const text = field.value.trim();
    if (!text) {
      setStatus("Write a message first.");
      return;
    }
    try {
      await postTalk(code, {
        text,
        to: document.getElementById("dm-talk-to").value,
      }, dmToken);
      field.value = "";
      signature = "";
      await poll();
    } catch (error) {
      setStatus(error.message);
    }
  });
  document.getElementById("shop-stall").addEventListener("change", (event) => {
    const counter = counterFor(event.target.value);
    document.getElementById("shop-name").value = counter.name;
    document.getElementById("shop-hint").textContent = stallById(counter.stall).hint;
    paintGoods(counter.goods.map((good) => ({ ...good, on: true })));
  });
  document.getElementById("base-find")?.addEventListener("input", paintBaseList);
  document.getElementById("base-list")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-add-base]");
    if (!button) return;
    addBaseItem(button.dataset.addBase);
  });
  document.getElementById("shop-open").addEventListener("click", () => {
    void publishCounter(true);
  });
  document.getElementById("dm-shop").addEventListener("change", async (event) => {
    if (!code) return;
    const open = event.target.checked;
    const published = lastRoom && typeof lastRoom.shop === "object" ? lastRoom.shop : null;
    const body = published ? { ...published, open } : { open };
    try {
      await setShop(code, body, dmToken);
      signature = "";
      setStatus(open ? "The counter is open." : "The counter is closed.");
    } catch (error) {
      event.target.checked = !open;
      setStatus(error.message);
    }
  });
  document.querySelector("[data-action='dm-xcard-clear']")?.addEventListener("click", () => { void clearXcard(); });
  document.getElementById("copy-code").addEventListener("click", () => {
    if (code) void copyText(code, document.getElementById("copy-code"));
  });
  document.getElementById("copy-secret")?.addEventListener("click", () => {
    if (dmToken) void copyText(dmToken, document.getElementById("copy-secret"));
  });
  bootCombat({
    getOrder: () => tableOrder,
    setOrder: (order) => { tableOrder = order; },
    save: saveOrder,
    room: () => lastRoom,
    status: setStatus,
    code: () => code,
  });
  document.getElementById("dm-turn-next")?.addEventListener("click", () => dmStep(1));
  document.getElementById("dm-turn-back")?.addEventListener("click", () => dmStep(-1));
  document.getElementById("dm-seat-party")?.addEventListener("click", () => { void seatParty(); });
  document.getElementById("dm-combatant-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    const name = form.elements.name.value.trim().slice(0, 80);
    if (!name) return;
    const bonus = Number(form.elements.bonus.value) || 0;
    const hp = Number(form.elements.hp.value);
    const acRaw = form.elements.ac.value.trim();
    const rolled = roll({ count: 1, sides: 20, modifier: bonus });
    const sequence = tableOrder.combatants.reduce((max, person) => Math.max(max, person.order), 0) + 1;
    tableOrder.combatants.push({
      id: crypto.randomUUID(),
      name,
      seat: "",
      init: rolled.total,
      bonus,
      die: rolled.kept[0],
      hp: Number.isInteger(hp) ? hp : 10,
      maxHp: Number.isInteger(hp) ? Math.max(hp, 1) : 10,
      ac: acRaw === "" ? null : Number(acRaw),
      marks: [],
      exhaustion: 0,
      death: blankDeath(),
      order: sequence,
      ...(form.elements.hidden?.checked ? { hidden: true } : {}),
    });
    form.elements.name.value = "";
    void saveOrder();
  });
  document.getElementById("module-order")?.addEventListener("click", (event) => {
    const hp = event.target.closest("[data-order-hp]");
    if (hp) {
      const person = tableOrder.combatants.find((item) => item.id === hp.dataset.id);
      if (!person) return;
      person.hp = Math.min(9999, Math.max(0, person.hp + Number(hp.dataset.orderHp)));
      if (person.hp > 0) person.death = blankDeath();
      void saveOrder();
      return;
    }
    const remove = event.target.closest("[data-order-remove]");
    if (remove) {
      tableOrder.combatants = tableOrder.combatants.filter((item) => item.id !== remove.dataset.orderRemove);
      if (tableOrder.activeId === remove.dataset.orderRemove) tableOrder.activeId = null;
      void saveOrder();
      return;
    }
    const pip = event.target.closest("[data-order-pip]");
    if (pip) {
      const person = tableOrder.combatants.find((item) => item.id === pip.dataset.id);
      if (!person) return;
      const death = cleanDeath(person.death);
      const index = Number(pip.dataset.index);
      const current = pip.dataset.orderPip === "failure" ? death.failure : death.success;
      const next = current === index + 1 ? index : index + 1;
      if (pip.dataset.orderPip === "failure") death.failure = next;
      else death.success = next;
      person.death = cleanDeath(death);
      void saveOrder();
    }
  });
  document.getElementById("module-order")?.addEventListener("change", (event) => {
    const target = event.target;
    if (target.dataset.orderExhaustion) {
      const person = tableOrder.combatants.find((item) => item.id === target.dataset.orderExhaustion);
      if (!person) return;
      const value = Number(target.value);
      person.exhaustion = Number.isInteger(value) ? Math.min(6, Math.max(0, value)) : 0;
      void saveOrder();
      return;
    }
    if (target.dataset.orderMark) {
      const person = tableOrder.combatants.find((item) => item.id === target.dataset.id);
      if (!person || !MARKS.includes(target.dataset.orderMark)) return;
      person.marks = person.marks.filter((mark) => mark !== target.dataset.orderMark);
      if (target.checked) person.marks.push(target.dataset.orderMark);
      void saveOrder();
    }
  });
  document.getElementById("copy-link").addEventListener("click", () => {
    if (playerUrl) void copyText(playerUrl, document.getElementById("copy-link"));
  });
  document.getElementById("dm-feed").addEventListener("click", (event) => {
    const button = event.target.closest("[data-feed]");
    if (!button) return;
    tools.feed = ["rolls", "table", "secret"].includes(button.dataset.feed) ? button.dataset.feed : "all";
    saveTools();
    if (lastRoom) renderRoom(lastRoom);
  });
  document.getElementById("party-strip").addEventListener("click", (event) => {
    const card = event.target.closest("[data-seat]");
    if (card) chooseSeat(card.dataset.seat);
  });
  document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const tag = event.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) return;
    if (event.key === "?") {
      event.preventDefault();
      document.getElementById("keys-dialog")?.showModal();
      return;
    }
    if (!code) return;
    if (event.key === "c" || event.key === "C") {
      event.preventDefault();
      void copyText(code, document.getElementById("copy-code"));
    } else if (event.key === "[") cycleSeat(-1);
    else if (event.key === "]") cycleSeat(1);
  });
  document.getElementById("open-keys")?.addEventListener("click", () => document.getElementById("keys-dialog").showModal());
  document.getElementById("close-keys")?.addEventListener("click", () => document.getElementById("keys-dialog").close());
  const initial = normalizeCode(new URLSearchParams(location.search).get("room"));
  if (initial.length === 4) showTable(initial);
  bootTools();
  setInterval(() => { void poll(); }, 1000);
}

boot();
