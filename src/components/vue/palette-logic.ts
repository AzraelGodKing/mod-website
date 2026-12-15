import type { SearchEntry } from "../../data/search-index";

// Scores one mod against the typed words. Every word has to match somewhere,
// so a question ("how do I…") finds nothing and the palette offers to ask it.
export function scoreMod(mod: SearchEntry, words: string[]): number {
  let total = 0;
  const name = mod.n.toLowerCase();
  for (const word of words) {
    if (name.startsWith(word)) total += 6;
    else if (name.includes(word)) total += 4;
    else if (mod.c.toLowerCase().includes(word) || mod.g.toLowerCase().includes(word)) total += 2;
    else if (mod.k.includes(word)) total += 1;
    else return 0;
  }
  return total;
}

// Best matches first; on a game's pages that game's mods win a tie.
export function rankMods(index: SearchEntry[], query: string, game?: string): SearchEntry[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return index
    .map((mod) => ({ mod, score: scoreMod(mod, words) + (game && mod.gs === game ? 0.5 : 0) }))
    .filter((hit) => hit.score >= 1)
    .sort((a, b) => b.score - a.score || a.mod.n.localeCompare(b.mod.n))
    .map((hit) => hit.mod);
}

export type AnswerBlock = { text: string; list?: undefined } | { list: string[]; text?: undefined };

// The model writes light Markdown. The palette shows it as plain paragraphs and
// bullet lists (as text, never as HTML), with emphasis marks and [n] markers removed.
export function answerBlocks(answer: string): AnswerBlock[] {
  const clean = (line: string) =>
    line
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/^#+\s*/, "")
      .trim();
  const blocks: AnswerBlock[] = [];
  for (const chunk of answer.replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = chunk.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    const bullets = lines.every((line) => /^([-*•]|\d+[.)])\s+/.test(line));
    if (bullets) blocks.push({ list: lines.map((line) => clean(line.replace(/^([-*•]|\d+[.)])\s+/, ""))) });
    else blocks.push({ text: clean(lines.join(" ")) });
  }
  return blocks;
}
