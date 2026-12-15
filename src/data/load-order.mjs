// RimWorld mod list checker: reads a ModsConfig.xml (or one package id per line)
// and checks Azrael's mods in it against their About.xml rules.

const KNOWN_NAMES = {
  "brrainz.harmony": "Harmony",
  "ludeon.rimworld": "Core",
  "ludeon.rimworld.royalty": "Royalty",
  "ludeon.rimworld.ideology": "Ideology",
  "ludeon.rimworld.biotech": "Biotech",
  "ludeon.rimworld.anomaly": "Anomaly",
  "ludeon.rimworld.odyssey": "Odyssey",
};

/**
 * Package ids in load order, lowercased, without repeats.
 * @param {string} text ModsConfig.xml, or ids one per line
 */
export function parseModList(text) {
  const source = String(text ?? "");
  const active = source.match(/<activeMods>([\s\S]*?)<\/activeMods>/)?.[1];
  const raw = active !== undefined || /<li>/.test(source)
    ? [...(active ?? source).matchAll(/<li>\s*([^<\s]+)\s*<\/li>/g)].map((match) => match[1])
    : source.split(/[\r\n,]+/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  // A Steam copy shows as "id_steam" in ModsConfig.xml; RimWorld treats it as the same mod.
  const ids = raw.map((id) => id.toLowerCase().replace(/_steam$/, ""));
  return [...new Set(ids)];
}

/**
 * @typedef {{ packageId: string; dependencies: { id: string; name: string }[]; incompatible: string[]; loadAfter: string[]; loadBefore: string[] }} LoadRules
 * @param {string[]} ids Package ids in load order.
 * @param {{ name: string; slug: string; rules: LoadRules }[]} mods Azrael's mods.
 * @returns {{ mod: string; slug: string; problems: { level: "error" | "warn"; text: string }[] }[]}
 */
export function checkLoadOrder(ids, mods) {
  const at = new Map(ids.map((id, index) => [id, index]));
  const names = { ...KNOWN_NAMES };
  for (const mod of mods) {
    names[mod.rules.packageId] = mod.name;
    for (const dep of mod.rules.dependencies) names[dep.id] ??= dep.name;
  }
  const label = (id) => names[id] ?? id;
  const results = [];
  for (const mod of mods) {
    const self = at.get(mod.rules.packageId);
    if (self === undefined) continue;
    const problems = [];
    for (const dep of mod.rules.dependencies) {
      const index = at.get(dep.id);
      if (index === undefined) problems.push({ level: "error", text: `Needs ${dep.name || dep.id}, which is not in the list.` });
      else if (index > self) problems.push({ level: "error", text: `${label(dep.id)} has to load above ${mod.name}.` });
    }
    for (const id of mod.rules.incompatible) {
      if (at.has(id)) problems.push({ level: "error", text: `Does not work with ${label(id)}. Turn one of them off.` });
    }
    for (const id of mod.rules.loadAfter) {
      if (mod.rules.dependencies.some((dep) => dep.id === id)) continue;
      const index = at.get(id);
      if (index !== undefined && index > self) problems.push({ level: "warn", text: `Move ${mod.name} below ${label(id)}.` });
    }
    for (const id of mod.rules.loadBefore) {
      const index = at.get(id);
      if (index !== undefined && index < self) problems.push({ level: "warn", text: `Move ${mod.name} above ${label(id)}.` });
    }
    results.push({ mod: mod.name, slug: mod.slug, problems });
  }
  return results;
}

/**
 * Load order advice for a shared RimWorld pack: the picked mods in an order that keeps every
 * loadAfter/loadBefore/dependency rule between them, what else they need, and picks that clash.
 * @param {{ name: string; slug: string; rules: LoadRules }[]} picked Azrael's mods in the pack, in pack order.
 * @returns {{ order: { name: string; slug: string }[]; needs: string[]; clashes: [string, string][] }}
 */
export function packLoadOrder(picked) {
  const byId = new Map(picked.map((mod) => [mod.rules.packageId, mod]));
  /** @type {Map<string, Set<string>>} mod id -> ids that must load above it */
  const above = new Map(picked.map((mod) => [mod.rules.packageId, new Set()]));
  for (const mod of picked) {
    const id = mod.rules.packageId;
    for (const other of [...mod.rules.loadAfter, ...mod.rules.dependencies.map((dep) => dep.id)]) {
      if (byId.has(other) && other !== id) above.get(id).add(other);
    }
    for (const other of mod.rules.loadBefore) {
      if (byId.has(other) && other !== id) above.get(other).add(id);
    }
  }
  // Stable: among mods that are free to go next, keep the pack's own order.
  const order = [];
  const placed = new Set();
  while (order.length < picked.length) {
    const next = picked.find((mod) => !placed.has(mod.rules.packageId) && [...above.get(mod.rules.packageId)].every((id) => placed.has(id)))
      // A loop in the rules: place the first unplaced mod and carry on.
      ?? picked.find((mod) => !placed.has(mod.rules.packageId));
    placed.add(next.rules.packageId);
    order.push({ name: next.name, slug: next.slug });
  }
  const needs = new Map();
  for (const mod of picked) {
    for (const dep of mod.rules.dependencies) {
      if (!byId.has(dep.id)) needs.set(dep.id, dep.name || KNOWN_NAMES[dep.id] || dep.id);
    }
  }
  /** @type {[string, string][]} */
  const clashes = [];
  for (const mod of picked) {
    for (const id of mod.rules.incompatible) {
      const other = byId.get(id);
      if (other && !clashes.some(([a, b]) => (a === other.name && b === mod.name) || (a === mod.name && b === other.name))) clashes.push([mod.name, other.name]);
    }
  }
  return { order, needs: [...needs.values()], clashes };
}
