/** Ctrl+K items. Each one clicks the control its selector names, so the page's own handlers run. */

export const playerPalette = [
  { label: "Dice", group: "Seat", selector: "#tab-dice", kbd: "1" },
  { label: "Roll for initiative", group: "Seat", selector: "#tab-order", kbd: "2" },
  { label: "Pack", group: "Seat", selector: "#tab-character", kbd: "3" },
  { label: "Notes", group: "Seat", selector: "#tab-notes", kbd: "4" },
  { label: "Table talk", group: "Seat", selector: "#tab-table", kbd: "5" },
  { label: "Party", group: "Seat", selector: "#tab-party", kbd: "6" },
  { label: "Battle map", group: "Seat", selector: "#open-map" },
  { label: "Roll the dice", group: "Dice", selector: '[data-action="roll"]', kbd: "R" },
  { label: "Light a flame", group: "Light", selector: ".wick-add summary" },
  { label: "The scene froze / moves again", group: "Light", selector: "#pause-scene" },
  { label: "Characters", group: "Seat", selector: "#open-roster" },
  { label: "Change table", group: "Seat", selector: "#edit-seat" },
  { label: "Save a copy of the night", group: "Saved night", selector: '[data-action="export-night"]' },
  { label: "Restore a saved night", group: "Saved night", selector: '[data-action="import-night"]' },
  { label: "X-card", group: "Safety", selector: "#xcard", hint: "pause scene" },
  { label: "Text size", group: "Display", selector: "#text-size" },
  { label: "Keys and display", group: "Display", selector: '[data-action="open-keys"]', kbd: "?" },
  { label: "Change seat", group: "Lantern", selector: 'a.ln-tool[href="/"]' },
];

const MODULES = [
  ["order", "Order", "initiative combat"],
  ["shop", "Shop", "market store"],
  ["spark", "Spark", "ideas names rumors"],
  ["threat", "Threat", "encounter budget"],
  ["notes", "Notes", ""],
  ["library", "Library", "monsters spells pdf"],
  ["packs", "Packs", "gear inventory"],
  ["rewards", "Rewards", "loot xp treasure"],
  ["story", "Story", "handouts quests npcs"],
  ["map", "Map", "battle grid fog"],
  ["table", "Table", "spotlight pause safety recap"],
];

export const dmPalette = [
  ...MODULES.map(([id, label, hint]) => ({ label, group: "Module", hint, selector: `[data-module="${id}"]` })),
  { label: "Copy code", group: "Table", selector: "#copy-code", kbd: "C" },
  { label: "Copy the DM secret", group: "Table", selector: "#copy-secret" },
  { label: "Copy the player link", group: "Table", selector: "#copy-link" },
  { label: "Show the code big", group: "Table", selector: "#toggle-code" },
  { label: "Open a table", group: "Table", selector: "#open-form button" },
  { label: "Text size", group: "Display", selector: "#text-size" },
  { label: "Keys", group: "Display", selector: "#open-keys", kbd: "?" },
  { label: "Change seat", group: "Lantern", selector: 'a.ln-tool[href="/"]' },
];
