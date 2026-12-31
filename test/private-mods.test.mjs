import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { catalogEntries, deprecatedRedirects, parseCatalogEntry, retiredSevenDaysMods } from "../scripts/collect-mods.mjs";
import { isDeprecatedMod, isPrivateMod, latestDownloads, pageRedirectLines, releaseStatus, replacementFor } from "../src/downloads/latest.mjs";

const publicMod = { game: "7-days-to-die", slug: "keep-backpacks", name: "Keep Backpacks", version: "1.0.0" };
const privateMod = { game: "7-days-to-die", slug: "poi-registry", name: "POI Registry", version: "0.1.0", private: true };

test("private (and hidden) mods are recognised", () => {
  assert.equal(isPrivateMod(privateMod), true);
  assert.equal(isPrivateMod({ ...publicMod, hidden: true }), true);
  assert.equal(isPrivateMod({ ...publicMod, private: "yes" }), false);
  assert.equal(isPrivateMod(publicMod), false);
});

test("a private mod.json is not a catalog entry", () => {
  assert.equal(parseCatalogEntry(JSON.stringify(privateMod)), null);
  assert.equal(parseCatalogEntry(JSON.stringify(publicMod)).slug, "keep-backpacks");
});

test("the catalog build skips a private mod in the mod repo", () => {
  const root = mkdtempSync(path.join(tmpdir(), "private-mods-"));
  try {
    for (const mod of [publicMod, privateMod]) {
      mkdirSync(path.join(root, mod.slug), { recursive: true });
      writeFileSync(path.join(root, mod.slug, "mod.json"), JSON.stringify(mod));
    }
    const slugs = catalogEntries(root).map((entry) => entry.mod.slug);
    assert.deepEqual(slugs, ["keep-backpacks"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a private mod gets no download link even if it is in downloads.json or a stale catalog", () => {
  const files = {
    "7-days-to-die/poi-registry": { version: "0.1.0", uploadedAt: "2026-11-09T00:00:00Z" },
    "7-days-to-die/keep-backpacks": { version: "1.0.0" },
  };
  const latest = latestDownloads([publicMod, privateMod], files);
  assert.deepEqual(Object.keys(latest), ["7-days-to-die/keep-backpacks"]);
  assert.ok(!JSON.stringify(latest).includes("poi-registry"));
});

test("the site's data modules keep private mods out of everything they hand to pages", async () => {
  // mods.ts and worker.ts filter the catalog with isPrivateMod; releaseStatus only ever sees that list.
  const filtered = [publicMod, privateMod].filter((mod) => !isPrivateMod(mod));
  assert.deepEqual(releaseStatus(filtered, {}).map((row) => row.key ?? `${row.game}/${row.slug}`), ["7-days-to-die/keep-backpacks"]);
});

const deprecatedMod = { game: "7-days-to-die", slug: "craftable-signs", name: "Craftable Canvas Signs", version: "1.0.0", deprecated: true, replacedBy: "craftables" };
const replacementMod = { game: "7-days-to-die", slug: "craftables", name: "Azrael Craftables", version: "1.0.0" };

test("a deprecated mod is hidden like a private one and names its replacement", () => {
  assert.equal(isDeprecatedMod(deprecatedMod), true);
  assert.equal(isPrivateMod(deprecatedMod), true);
  assert.equal(parseCatalogEntry(JSON.stringify(deprecatedMod)), null);
  assert.deepEqual(replacementFor(deprecatedMod), { from: "7-days-to-die/craftable-signs", to: "7-days-to-die/craftables" });
  assert.equal(replacementFor({ ...deprecatedMod, replacedBy: "../evil" }), null);
  assert.equal(replacementFor({ ...deprecatedMod, deprecated: false }), null);
  assert.equal(replacementFor({ ...deprecatedMod, replacedBy: "craftable-signs" }), null);
});

test("deprecated mods redirect only to a replacement that is on the site", () => {
  const root = mkdtempSync(path.join(tmpdir(), "deprecated-mods-"));
  try {
    const orphan = { ...deprecatedMod, slug: "stained-glass", replacedBy: "gone" };
    for (const mod of [replacementMod, deprecatedMod, orphan]) {
      mkdirSync(path.join(root, mod.slug), { recursive: true });
      writeFileSync(path.join(root, mod.slug, "mod.json"), JSON.stringify(mod));
    }
    assert.deepEqual(catalogEntries(root).map((entry) => entry.mod.slug), ["craftables"]);
    const redirects = deprecatedRedirects(root, new Set(["7-days-to-die/craftables"]));
    assert.deepEqual(redirects, { "7-days-to-die/craftable-signs": "7-days-to-die/craftables" });
    assert.deepEqual(pageRedirectLines(redirects), [
      "/7-days-to-die/craftable-signs /7-days-to-die/craftables/ 301",
      "/7-days-to-die/craftable-signs/ /7-days-to-die/craftables/ 301",
    ]);
    // The update checker's list: every deprecated 7 Days mod with its Mods folder, and a gone
    // replacement counts as none.
    mkdirSync(path.join(root, "craftable-signs", "mod"), { recursive: true });
    writeFileSync(path.join(root, "craftable-signs", "mod", "ModInfo.xml"), '<xml><Name value="AzraelCraftableSigns" /></xml>');
    assert.deepEqual(retiredSevenDaysMods(root, new Set(["7-days-to-die/craftables"])), [
      { slug: "craftable-signs", name: "Craftable Canvas Signs", folder: "AzraelCraftableSigns", by: "craftables" },
      { slug: "stained-glass", name: "Craftable Canvas Signs", folder: "stained-glass", by: null },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
