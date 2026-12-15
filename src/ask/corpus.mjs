// "Ask the mods": the text the helper answers from, and keyword ranking over it.
// Built at site build time into /ask-corpus.json (src/pages/ask-corpus.json.ts);
// the Worker ranks it per question. Pure functions, so the tests run them in Node.

const CHUNK_MAX = 1800;

/**
 * Turns any guide value (strings, feature objects, nested lists) into plain lines.
 * @param {unknown} value
 * @returns {string[]}
 */
export function flatten(value) {
  if (value == null || value === false) return [];
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (typeof value === "number") return [String(value)];
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (typeof value === "object") {
    const record = /** @type {Record<string, unknown>} */ (value);
    const head = [record.title, record.name, record.label, record.q, record.question, record.cmd, record.mod]
      .filter((part) => typeof part === "string" && part.trim())
      .join(": ");
    const rest = Object.entries(record)
      .filter(([key]) => !["title", "name", "label", "q", "question", "cmd", "mod", "id", "icon", "image", "src", "href", "url"].includes(key))
      .flatMap(([, inner]) => flatten(inner));
    if (head && rest.length) return [`${head}: ${rest.join(" ")}`];
    if (head) return [head];
    return rest;
  }
  return [];
}

/**
 * Splits lines into chunks no longer than CHUNK_MAX, keeping lines whole.
 * @param {string[]} lines
 */
function pack(lines) {
  /** @type {string[]} */
  const out = [];
  let current = "";
  for (const line of lines) {
    const piece = line.length > CHUNK_MAX ? line.slice(0, CHUNK_MAX) : line;
    if (current && current.length + piece.length + 1 > CHUNK_MAX) {
      out.push(current);
      current = "";
    }
    current = current ? `${current}\n${piece}` : piece;
  }
  if (current) out.push(current);
  return out;
}

/**
 * @typedef {{ id: string, mod: string, game: string, title: string, url: string, text: string }} Chunk
 * @typedef {{ slug: string, name: string, game: string, gameName: string, description: string, version: string,
 *   gameVersions?: string[], installs?: string, category?: string, short?: string,
 *   guide?: Record<string, unknown> | null, changelog?: { version: string, notes: string[] }[],
 *   commands?: unknown, configs?: unknown }} CorpusMod
 */

/**
 * @param {CorpusMod[]} mods
 * @returns {Chunk[]}
 */
export function buildChunks(mods) {
  /** @type {Chunk[]} */
  const chunks = [];
  for (const mod of mods) {
    const key = `${mod.game}/${mod.slug}`;
    const url = `/${mod.game}/${mod.slug}`;
    const label = `${mod.name} (${mod.gameName})`;
    const add = (/** @type {string} */ part, /** @type {string} */ title, /** @type {string[]} */ lines, /** @type {string} */ anchor = "") => {
      pack(lines).forEach((text, at) => {
        chunks.push({ id: `${key}#${part}${at ? `-${at + 1}` : ""}`, mod: key, game: mod.game, title, url: `${url}${anchor}`, text: `${label}. ${text}` });
      });
    };
    const guide = mod.guide ?? {};
    add("about", mod.name, [
      mod.description,
      ...(mod.short ? [mod.short] : []),
      `Latest version: ${mod.version}.`,
      ...(mod.gameVersions?.length ? [`Works on game version ${mod.gameVersions.join(", ")}.`] : []),
      ...(mod.category ? [`Category: ${mod.category}.`] : []),
      ...(mod.installs ? [`Where it installs: ${mod.installs}`] : []),
      ...flatten(guide.overview),
      ...flatten(guide.badges),
      ...flatten(guide.notes),
    ]);
    const sections = Array.isArray(guide.sections) ? guide.sections : [];
    for (const section of sections) {
      const record = /** @type {Record<string, unknown>} */ (section);
      const name = typeof record.label === "string" ? record.label : "Features";
      const id = typeof record.id === "string" ? record.id : "features";
      add(`s-${id}`, `${mod.name}: ${name}`, flatten(record.features ?? record));
    }
    const compat = [
      ...flatten(guide.worksWith).map((line) => `Works with ${line}`),
      ...flatten(guide.avoid).map((line) => `Leave off / conflicts: ${line}`),
      ...flatten(guide.compatNotes),
    ];
    if (compat.length) add("compat", `${mod.name}: compatibility`, compat);
    if (guide.faq) add("faq", `${mod.name}: FAQ`, flatten(guide.faq));
    if (mod.commands) add("commands", `${mod.name}: commands`, flatten(mod.commands));
    if (mod.configs) add("config", `${mod.name}: settings file`, flatten(mod.configs));
    const changes = (mod.changelog ?? []).slice(0, 6).map((entry) => `Version ${entry.version}: ${entry.notes.join(" ")}`);
    if (changes.length) add("changes", `${mod.name}: changelog`, changes, "#changelog");
  }
  return chunks;
}

const STOP = new Set(
  "a an and are as at be but by can do does for from how i if in into is it its me my of on or so that the their them then there these this to was what when where which who why will with you your mod mods".split(" "),
);

// Just enough stemming that "conflicts" finds "conflict" and "settings" finds "setting".
/** @param {string} word */
function stem(word) {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us")) return word.slice(0, -1);
  return word;
}

/** @param {string} text */
export function tokenize(text) {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9'+.-]*[a-z0-9]|[a-z0-9]/g) ?? [])
    .map((word) => word.replace(/'s$/, ""))
    .filter((word) => !STOP.has(word))
    .map(stem);
}

/**
 * Okapi BM25 over the chunks. Small enough to rebuild per Worker instance.
 * @param {Chunk[]} chunks
 */
export function keywordIndex(chunks) {
  const docs = chunks.map((chunk) => {
    const terms = new Map();
    for (const word of tokenize(`${chunk.title} ${chunk.text}`)) terms.set(word, (terms.get(word) ?? 0) + 1);
    let length = 0;
    for (const count of terms.values()) length += count;
    return { terms, length };
  });
  const df = new Map();
  for (const doc of docs) for (const word of doc.terms.keys()) df.set(word, (df.get(word) ?? 0) + 1);
  const avg = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(docs.length, 1);
  const k1 = 1.2;
  const b = 0.75;
  /** @param {string} query */
  return (query) => {
    const words = [...new Set(tokenize(query))];
    return docs.map((doc) => {
      let score = 0;
      for (const word of words) {
        const tf = doc.terms.get(word);
        if (!tf) continue;
        const n = df.get(word) ?? 0;
        const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.length) / avg)));
      }
      return score;
    });
  };
}

/**
 * @param {Float32Array | number[]} a
 * @param {Float32Array | number[]} b
 */
export function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Blends keyword and meaning scores, nudges the mod (or game) being viewed,
 * and returns the best chunk positions.
 * @param {{ chunks: Chunk[], keyword: number[], semantic?: number[] | null, mod?: string, game?: string, limit?: number }} input
 */
export function rankChunks({ chunks, keyword, semantic, mod, game, limit = 6 }) {
  const top = Math.max(...keyword, 0);
  const scores = chunks.map((chunk, at) => {
    const k = top > 0 ? keyword[at] / top : 0;
    // bge cosine scores sit roughly between 0.3 (unrelated) and 0.9 (same text).
    const s = semantic ? Math.max(0, (semantic[at] - 0.3) / 0.6) : 0;
    let score = semantic ? 0.45 * k + 0.55 * s : k;
    if (mod && chunk.mod === mod) score *= 1.6;
    else if (game && chunk.game === game) score *= 1.15;
    return { at, score };
  });
  return scores
    .filter((entry) => entry.score > 0.05)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.at);
}
