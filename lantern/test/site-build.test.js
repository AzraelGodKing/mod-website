import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { shellFiles } from "../site/build/static.mjs";

test("the offline copy keeps pages, built files, table modules and Latin fonts only", () => {
  const dist = "/x/dist";
  const files = [
    "index.html", "player.html", "dm.html", "watch.html", "sw.js",
    "_astro/Shell.abc.css", "_astro/client.abc.js", "_astro/client.abc.js.map",
    "_astro/inter-latin-wght-normal.abc.woff2", "_astro/inter-latin-ext-wght-normal.abc.woff2",
    "_astro/inter-cyrillic-wght-normal.abc.woff2",
    "src/app.js", "vendor/pdfjs/pdf.min.mjs", "icons/lantern-192.png", "manifest.webmanifest",
  ].map((file) => join(dist, file));
  const shell = shellFiles(files, dist);
  assert.equal(shell[0], "/");
  for (const url of ["/player.html", "/dm.html", "/watch.html", "/src/app.js", "/_astro/Shell.abc.css", "/_astro/inter-latin-wght-normal.abc.woff2", "/icons/lantern-192.png"]) {
    assert.ok(shell.includes(url), url);
  }
  for (const url of ["/sw.js", "/vendor/pdfjs/pdf.min.mjs", "/_astro/client.abc.js.map", "/_astro/inter-latin-ext-wght-normal.abc.woff2", "/_astro/inter-cyrillic-wght-normal.abc.woff2"]) {
    assert.ok(!shell.includes(url), url);
  }
});
