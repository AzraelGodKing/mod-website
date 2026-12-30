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
  "big-magic-box": {
    category: "Gameplay",
    installs: "server",
    short: "A box that sorts: drop loot in, close it, and each item flies to the nearby crate that already holds it.",
  },
  "biome-cough-sound": {
    category: "HUD & sound",
    installs: "client",
    short: "Swap or mute the biome hazard cough. /cough picks any game sound or your own files.",
  },
  "blood-moon-sound": {
    category: "HUD & sound",
    installs: "optional",
    short: "Server posts blood moon alerts to Discord and chat. Players can add custom sounds, a countdown and warnings.",
  },
  "boss-aura-calm": {
    category: "Fixes",
    installs: "server",
    short: "Bosses stop warping and greying your screen, and their warning sound plays once.",
  },
  "butcher-block": {
    category: "Gameplay",
    installs: "server",
    short: "Put coop chickens in, close it, and get raw meat, feathers and bone with your harvesting perks.",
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
  "drag-spread": {
    category: "Gameplay",
    installs: "client",
    short: "Drag a held stack across slots to split it evenly or drop 1 in each.",
  },
  "drone-loot-filter": {
    category: "Gameplay",
    installs: "optional",
    short: "Pick the items your Auto-Loot drone leaves alone, and hear when its storage fills up.",
  },
  "gyro-safe": {
    category: "Fixes",
    installs: "both",
    short: "Gyrocopters stop damaging blocks and terrain they hit.",
  },
  "honk-door-fix": {
    category: "Fixes",
    installs: "server",
    short: "Stops the error spam from honking near the top of the world.",
  },
  "k9-death-sound": {
    category: "HUD & sound",
    installs: "optional",
    short: "Wolves, coyotes and zombie dogs honk a bicycle horn when they die and make silly noises when hurt.",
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
  "no-ding-sound": {
    category: "HUD & sound",
    installs: "server",
    short: "Swaps the unbreakable-block ding for a bicycle horn.",
  },
  "no-fog": {
    category: "HUD & sound",
    installs: "client",
    short: "Fog stays off every time you join, no more typing gfx pp fog. /fog brings it back.",
  },
  "quest-disconnect-fix": {
    category: "Fixes",
    installs: "server",
    short: "Fixes ghost players and broken parties after quests and drones.",
  },
  "remove-any-entity": {
    category: "Server admin",
    installs: "server",
    short: "Stop or swap any zombie or animal spawn, everywhere or per biome.",
  },
  "repair-pad": {
    category: "Gameplay",
    installs: "server",
    short: "Step on a powered pad and every damaged block in your land claim gets repaired.",
  },
  "slot-lock-fix": {
    category: "Fixes",
    installs: "client",
    short: "Locked backpack and storage slots actually stay locked.",
  },
  "spawn-tuner": {
    category: "Server admin",
    installs: "server",
    short: "Tune spawn rates, max zombies and hordes live from the console.",
  },
  speedometer: {
    category: "HUD & sound",
    installs: "client",
    short: "Shows your vehicle speed on the HUD in MPH or KM/H.",
  },
  "stress-dysentery-fix": {
    category: "Fixes",
    installs: "server",
    short: "PROJECT Z: stress in a fight no longer gives you dysentery.",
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
  "turret-claim-guard": {
    category: "Gameplay",
    installs: "server",
    short: "Your turrets stop chewing up the blocks inside your land claim.",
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
