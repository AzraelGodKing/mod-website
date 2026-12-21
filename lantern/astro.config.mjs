// Lantern pages are built with Astro (Vue islands, Tailwind v4) into dist/.
// The table logic in src/ stays plain ES modules: tests and the Worker import it
// directly, and the build copies it to dist/src so the pages load it unchanged.
import { defineConfig } from "astro/config";
import vue from "@astrojs/vue";
import tailwindcss from "@tailwindcss/vite";
import { lanternStatic } from "./site/build/static.mjs";

export default defineConfig({
  srcDir: "./site",
  publicDir: "./public",
  outDir: "./dist",
  site: "https://lantern.azraelsmods.com",
  // player.html, dm.html and watch.html are shared as links and QR codes: keep the .html names.
  build: { format: "file", inlineStylesheets: "never" },
  trailingSlash: "ignore",
  integrations: [vue(), lanternStatic()],
  vite: { plugins: [tailwindcss()] },
  devToolbar: { enabled: false },
});
