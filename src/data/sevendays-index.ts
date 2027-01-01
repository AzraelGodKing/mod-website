import type { ModEntry } from "./mods";

export type Installs = "server" | "client" | "both" | "optional";

export interface IndexInfo {
  category: string;
  installs: Installs;
  short: string;
}

export const sevendaysCategories = ["Fixes", "Server admin", "Crafting", "Gameplay", "HUD & sound"];

export const installLabels: Record<Installs, string> = {
  server: "Server only",
  client: "Client only",
  both: "Server + clients",
  optional: "Server, client optional",
};

export const installHints: Record<Installs, string> = {
  server: "Install on the server. Players install nothing.",
  client: "Each player installs it. The server needs nothing.",
  both: "Install on the server and on every player's game.",
  optional: "Install on the server. Players can add it too; each side works without the other.",
};

const known: Record<string, IndexInfo> = {
  "backpack-plus": {
    category: "Gameplay",
    installs: "server",
    short: "A 119-slot backpack in one 17x7 grid with no scrolling, carry weight rebalanced to match.",
  },
  "blood-moon-sound": {
    category: "HUD & sound",
    installs: "optional",
    short: "Server posts blood moon alerts to Discord and chat. Players can add custom sounds, a countdown and warnings.",
  },
  "craft-from-chests": {
    category: "Crafting",
    installs: "client",
    short: "Crafting pulls materials from chests inside your land claim.",
  },
  craftables: {
    category: "Crafting",
    installs: "server",
    short: "Craft blocks the game never lets you craft: POI picture signs and church stained glass. Each one can be turned off.",
  },
  "azrael-paints": {
    category: "Crafting",
    installs: "server",
    short: "A Stained Glass paint for the paint brush: the stained glass look on any solid block.",
  },
  "drone-loot-filter": {
    category: "Gameplay",
    installs: "optional",
    short: "Pick the items your Auto-Loot drone leaves alone, and hear when its storage fills up.",
  },
  "knuckles-driver-tweaks": {
    category: "Gameplay",
    installs: "server",
    short: "Steel Knuckles butcher fast at 75% yield, and the Impact Driver mines stone and ore.",
  },
  "keep-backpacks": {
    category: "Gameplay",
    installs: "server",
    short: "Death backpacks never despawn. /mybag finds them.",
  },
  "repair-pad": {
    category: "Gameplay",
    installs: "server",
    short: "Step on a powered pad and every damaged block in your land claim gets repaired.",
  },
  "storage-backpack": {
    category: "Gameplay",
    installs: "optional",
    short: "A placeable backpack that packs up with everything still inside.",
  },
  "tame-rabbits": {
    category: "Gameplay",
    installs: "server",
    short: "Grab rabbits bare-handed like chickens, keep them tame, and farm leather and fat in a Rabbit Hutch.",
  },
  "upgrade-bench": {
    category: "Crafting",
    installs: "both",
    short: "Combine two mods of the same quality into one a level higher.",
  },
  "zombie-and-animal-bait": {
    category: "Gameplay",
    installs: "server",
    short: "Throwable bait that pulls zombies and animals in to eat.",
  },
  "zombie-and-animal-bait-ui": {
    category: "Gameplay",
    installs: "client",
    short: "Thrall roster, name tags and bestiary for the Bait mod.",
  },
  "block-guard": {
    category: "Gameplay",
    installs: "optional",
    short: "Your turrets and gyrocopters stop wrecking your base: no turret block damage in your claim, no gyro crash damage.",
  },
  "client-tweaks": {
    category: "HUD & sound",
    installs: "client",
    short: "Drag Spread, No Fog, Speedometer and Biome Cough in one player-side mod. Each part can be turned off.",
  },
  "honk-sounds": {
    category: "HUD & sound",
    installs: "optional",
    short: "Bicycle horns: dogs, wolves and coyotes honk when they die, and unbreakable blocks honk instead of ding.",
  },
  "project-z-fixes": {
    category: "Fixes",
    installs: "server",
    short: "PROJECT Z: no stress dysentery in fights, and bosses stop warping your screen.",
  },
  "server-fixes": {
    category: "Fixes",
    installs: "server",
    short: "Stops honk error spam at the top of the world, ghost players after logout, and parties broken by drones.",
  },
  "smart-boxes": {
    category: "Gameplay",
    installs: "server",
    short: "Boxes that work when you close them: Big Magic Box sorts your loot, Butcher Block butchers coop chickens.",
  },
  "spawn-control": {
    category: "Server admin",
    installs: "server",
    short: "Stop or swap any zombie or animal spawn, and tune spawn rates, caps and hordes live from the console.",
  },
};

// A new mod shows up before anyone writes its entry above, so its install side
// comes from the wording the mod.json descriptions already use.
export function guessInstalls(description: string): Installs {
  const text = description.toLowerCase();
  if (/server and every player|on the server and|on every player.*server/.test(text)) return "both";
  if (/server-side|server only|players install nothing|players do not (need|install)/.test(text)) return "server";
  if (/client-side|only players need it|the server needs nothing|server does not need/.test(text)) return "client";
  return "both";
}

function firstSentence(description: string): string {
  const match = description.match(/^.*?[.!?](\s|$)/);
  return (match ? match[0] : description).trim();
}

export function indexInfo(mod: ModEntry): IndexInfo {
  return (
    known[mod.slug] ?? {
      category: "Gameplay",
      installs: guessInstalls(mod.description),
      short: firstSentence(mod.description),
    }
  );
}
