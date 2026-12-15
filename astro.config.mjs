// @ts-check
import { defineConfig } from 'astro/config';
import vue from '@astrojs/vue';
import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
  site: 'https://azraelsmods.com',
  // Vue powers the interactive islands (quick search, theme switch, Ask the mods).
  // Every other part of a page stays plain HTML with no framework code.
  integrations: [vue()],
  vite: {
    plugins: [tailwindcss()],
  },
});
