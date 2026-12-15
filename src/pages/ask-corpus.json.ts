import type { APIRoute } from "astro";
import { createHash } from "node:crypto";
import { buildChunks } from "../ask/corpus.mjs";
import { games } from "../data/games";
import { hubInfo } from "../data/hub-index";
import { mods } from "../data/mods";
import { commandsFor } from "../data/sevendays-commands";
import configs from "../data/sevendays-configs.json";
import { indexInfo, installHints } from "../data/sevendays-index";
import { publicNote } from "../../scripts/release-notes.mjs";

// What "Ask the mods" answers from: every public mod's description, guide, FAQ,
// compatibility notes, commands, settings files and recent changelog. The Worker
// reads this file; the hash tells it when to re-embed (src/ask/ask.mjs).
export const GET: APIRoute = () => {
  const chunks = buildChunks(
    mods.map((mod) => {
      const sevendays = mod.game === "7-days-to-die";
      const info = sevendays ? indexInfo(mod) : hubInfo(mod);
      return {
        slug: mod.slug,
        name: mod.name,
        game: mod.game,
        gameName: games.find((game) => game.slug === mod.game)?.name ?? mod.game,
        description: mod.description,
        version: mod.version,
        gameVersions: mod.gameVersions,
        category: info.category,
        short: info.short,
        installs: sevendays ? installHints[indexInfo(mod).installs] : undefined,
        guide: mod.guide as Record<string, unknown> | null | undefined,
        changelog: (mod.changelog ?? []).map((entry) => ({
          version: entry.version,
          notes: entry.notes.map((note) => publicNote(note)).filter((note): note is string => Boolean(note)),
        })),
        commands: sevendays ? commandsFor(mod.slug) : undefined,
        configs: sevendays ? (configs as Record<string, unknown>)[mod.slug] : undefined,
      };
    }),
  );
  const hash = createHash("sha256").update(JSON.stringify(chunks)).digest("hex").slice(0, 16);
  return new Response(JSON.stringify({ hash, chunks }), {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
};
