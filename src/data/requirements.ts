// What a mod needs (mod.requires) as links, and the add-ons that need it.
import { isNotReady, modsForGame, type ModEntry } from "./mods";

export interface NeedLink {
  name: string;
  href?: string;
  // Another site (Steam, Thunderstore, Nexus): opens in a new tab.
  external?: boolean;
}

// Things that aren't on this site. Keyed by the lowercased requires name without version numbers.
const outside: Record<string, Record<string, string>> = {
  rimworld: {
    harmony: "https://steamcommunity.com/sharedfiles/filedetails/?id=2009463077",
  },
  "sun-haven": {
    bepinex: "https://thunderstore.io/c/sun-haven/p/BepInEx/BepInExPack/",
  },
  "7-days-to-die": {
    "drone automation": "https://www.nexusmods.com/7daystodie/mods/11179",
  },
};

const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const bare = (name: string) => name.toLowerCase().replace(/\s*v?\d+(\.\d+)*\s*$/, "").trim();

// A requires name is matched to a mod on this site by its name or by its 7 Days folder
// (ModInfo Name, e.g. "Bait" for the AzraelBait folder).
function findOnSite(game: string, name: string): ModEntry | undefined {
  const wanted = key(name);
  return modsForGame(game).find(
    (entry) =>
      !isNotReady(entry) &&
      (key(entry.name) === wanted || (entry.folder && (key(entry.folder) === wanted || key(entry.folder) === `azrael${wanted}`))),
  );
}

export function needLinks(mod: ModEntry): NeedLink[] {
  return (mod.requires ?? []).map((name) => {
    const local = findOnSite(mod.game, name);
    if (local && local.slug !== mod.slug) return { name: local.name, href: `/${local.game}/${local.slug}/` };
    const href = outside[mod.game]?.[bare(name)];
    return href ? { name, href, external: true } : { name };
  });
}

// Mods on this site whose requires list names this mod.
export function addOnsFor(mod: ModEntry): ModEntry[] {
  return modsForGame(mod.game).filter(
    (entry) =>
      entry.slug !== mod.slug &&
      !isNotReady(entry) &&
      (entry.requires ?? []).some((name) => findOnSite(entry.game, name)?.slug === mod.slug),
  );
}
