// One-sentence answers for the words a first-time player may not know.
// Shown by Tip.astro (the small "i" button) wherever the word appears.

export const glossary = {
  sha256: {
    label: "SHA-256",
    text: "A fingerprint of the file. If the code on your copy matches this one, the download is complete and untouched. Most people can skip it.",
  },
  installsOn: {
    label: "Installs on",
    text: "Where the mod goes. Server: only on the machine hosting the game. Client: on each player's own game. Both: in both places.",
  },
  bepinex: {
    label: "BepInEx",
    text: "A free mod loader. Sun Haven mods need BepInEx 5 in the game folder before they can run.",
  },
  harmony: {
    label: "Harmony",
    text: "A free helper library many RimWorld mods use. Get it from the Steam Workshop and keep it at the top of your mod list.",
  },
  eac: {
    label: "EAC",
    text: "EasyAntiCheat. It blocks mods, so 7 Days to Die has to start with it turned off. The game's launcher has a switch for it.",
  },
  rss: {
    label: "RSS",
    text: "A feed a news reader app can follow, so new versions show up there without visiting the site.",
  },
  pack: {
    label: "Pack",
    text: "Tick the mods you want and download them as one zip. You can also make a link to share the same set with friends.",
  },
} as const;

export type GlossaryTerm = keyof typeof glossary;
