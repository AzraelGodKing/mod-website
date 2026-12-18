/**
 * After the Astro build: copy the browser modules in src/ to dist/src, then
 * write dist/sw.js with the list of files the offline copy should hold.
 */
import { cp, readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path)));
    else out.push(path);
  }
  return out;
}

/** Files the offline copy keeps: pages, built styles and scripts, table modules, icons. PDF reading stays online. */
export function shellFiles(files, dist) {
  const urls = files
    .map((file) => "/" + relative(dist, file).split(sep).join("/"))
    .filter((url) => !url.startsWith("/vendor/") && url !== "/sw.js" && !url.endsWith(".map"))
    .filter((url) => /\.(html|css|js|svg|png|webmanifest|woff2)$/.test(url))
    // Fonts: only the Latin files. The browser fetches other scripts' files when a page needs them.
    .filter((url) => !url.endsWith(".woff2") || /-latin-wght-/.test(url));
  return ["/", ...urls.sort()];
}

export function lanternStatic() {
  return {
    name: "lantern-static",
    hooks: {
      "astro:build:done": async ({ dir }) => {
        const dist = fileURLToPath(dir);
        await cp(join(ROOT, "src"), join(dist, "src"), { recursive: true });
        const files = await walk(dist);
        const shell = shellFiles(files, dist);
        const hash = createHash("sha256");
        for (const file of files.sort()) hash.update(await readFile(file));
        const template = await readFile(join(ROOT, "site", "sw.template.js"), "utf8");
        const sw = template
          .replace("__CACHE__", `lantern-shell-${hash.digest("hex").slice(0, 10)}`)
          .replace("__SHELL__", JSON.stringify(shell, null, 2));
        await writeFile(join(dist, "sw.js"), sw);
      },
    },
  };
}
