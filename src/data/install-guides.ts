// Plain step-by-step install help for first-time players, one guide per game.
// Shown on every mod page ("How to install"), on /<game>/install/, and in the
// note that pops up after a Download click (Base.astro reads `folder`).

export interface InstallGuide {
  game: string;
  // Where the zip's contents go, for a Steam install on Windows.
  folder: string;
  // The same folder said in words, for people who don't use Steam's default drive.
  folderHint: string;
  // What has to be there before the first mod (empty when nothing).
  before: string[];
  steps: string[];
  // Quick checks when a mod doesn't show up.
  stuck: string[];
}

export const installGuides: Record<string, InstallGuide> = {
  rimworld: {
    game: "rimworld",
    folder: String.raw`C:\Program Files (x86)\Steam\steamapps\common\RimWorld\Mods`,
    folderHint: "In Steam, right-click RimWorld, pick Manage, then Browse local files. The Mods folder is next to Data.",
    before: ["If the mod page says it needs Harmony, subscribe to Harmony on the Steam Workshop first (it's free)."],
    steps: [
      "Download the zip from the mod's page.",
      "Unzip it into RimWorld's Mods folder, so the mod has its own folder there.",
      "Start RimWorld, open Mods from the main menu, and tick the mod.",
      "Put Harmony at the top of the list if you use it, then restart when the game asks.",
    ],
    stuck: [
      "The mod isn't in the list: check that its folder sits straight inside Mods, not inside a second folder with the same name.",
      "Red text in the Mods menu usually means something it needs (like Harmony) is missing or below it.",
    ],
  },
  "sun-haven": {
    game: "sun-haven",
    folder: String.raw`C:\Program Files (x86)\Steam\steamapps\common\Sun Haven\BepInEx\plugins`,
    folderHint: "In Steam, right-click Sun Haven, pick Manage, then Browse local files. Then open BepInEx, then plugins.",
    before: [
      "These mods run on BepInEx 5, a free mod loader. Unzip BepInEx 5 (x64) into the Sun Haven game folder and start the game once so it makes its folders.",
      "Easiest way: a mod manager such as r2modman installs BepInEx and the mods for you from Thunderstore.",
    ],
    steps: [
      "Download the zip from the mod's page.",
      "Unzip it into Sun Haven's BepInEx\\plugins folder.",
      "Start Sun Haven. The mod loads on its own; there is nothing to turn on.",
    ],
    stuck: [
      "No BepInEx\\plugins folder: BepInEx isn't installed yet, or the game hasn't been started once since.",
      "Nothing changes in game: make sure you used BepInEx 5, not 6.",
    ],
  },
  "7-days-to-die": {
    game: "7-days-to-die",
    folder: String.raw`C:\Program Files (x86)\Steam\steamapps\common\7 Days To Die\Mods`,
    folderHint: "In Steam, right-click 7 Days to Die, pick Manage, then Browse local files. Make a folder named Mods there if there isn't one.",
    before: ["Check the mod's \"Installs on\" line: some go on the server only, some on every player's game, some on both."],
    steps: [
      "Download the zip from the mod's page.",
      "Unzip it into the game's Mods folder, so the mod has its own folder there. On a server, use the server's Mods folder instead.",
      "Start the game with EasyAntiCheat (EAC) turned off. The launcher has a switch for it.",
    ],
    stuck: [
      "The mod doesn't load: check that its folder sits straight inside Mods, not inside a second folder with the same name.",
      "Joining a server fails: the server and the players need the same version of mods that install on both.",
    ],
  },
};

export function installGuideFor(game: string): InstallGuide | undefined {
  return installGuides[game];
}
