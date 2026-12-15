import { games } from "./games";
import { hubInfo } from "./hub-index";
import { mods as allMods, previewFor } from "./mods";
import { indexInfo } from "./sevendays-index";

export interface SearchEntry {
  /** name */
  n: string;
  /** game name */
  g: string;
  /** game slug */
  gs: string;
  /** page URL */
  u: string;
  /** category */
  c: string;
  /** short line */
  s: string;
  /** extra words to match: slug and description, lower case */
  k: string;
  /** thumbnail */
  t?: string;
}

const gameName = (slug: string) => games.find((game) => game.slug === slug)?.name ?? slug;

// Every mod, for the quick search (Ctrl+K). Served as /search-index.json.
export function searchIndex(): SearchEntry[] {
  return allMods.map((mod) => {
    const info = mod.game === "7-days-to-die" ? indexInfo(mod) : hubInfo(mod);
    const thumb = previewFor(mod)?.thumb;
    return {
      n: mod.name,
      g: gameName(mod.game),
      gs: mod.game,
      u: `/${mod.game}/${mod.slug}`,
      c: info.category,
      s: info.short,
      k: `${mod.slug} ${mod.description}`.toLowerCase(),
      ...(thumb ? { t: thumb } : {}),
    };
  });
}
