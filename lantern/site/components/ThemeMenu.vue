<script setup>
// Colour theme picker. Auto follows the page: Ember on the player seat, Midnight on the DM screen.
import { onMounted, ref } from "vue";

const THEMES = [
  { id: "auto", label: "Auto", note: "Ember for players, Midnight for the DM" },
  { id: "ember", label: "Ember", note: "Warm firelight" },
  { id: "midnight", label: "Midnight", note: "Cool slate" },
  { id: "parchment", label: "Parchment", note: "Light, for daylight tables" },
];
const KEY = "lantern.theme";
const open = ref(false);
const choice = ref("auto");

function apply(id) {
  const root = document.documentElement;
  const role = document.body.dataset.role;
  const theme = id === "auto" ? (role === "dm" ? "midnight" : "ember") : id;
  root.dataset.theme = theme;
  const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg || "#0f0c0a");
}

function pick(id) {
  choice.value = id;
  try { localStorage.setItem(KEY, id); } catch {}
  apply(id);
  open.value = false;
}

function onKey(event) {
  if (event.key === "Escape" && open.value) {
    open.value = false;
    event.stopPropagation();
  }
}

onMounted(() => {
  try { choice.value = localStorage.getItem(KEY) || "auto"; } catch {}
  document.addEventListener("click", (event) => {
    if (open.value && !event.target.closest?.(".ln-theme")) open.value = false;
  });
});
</script>

<template>
  <div class="ln-theme" @keydown="onKey">
    <button type="button" class="ln-tool" :aria-expanded="open ? 'true' : 'false'" aria-haspopup="true" title="Theme" @click="open = !open">
      <svg class="ln-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>
      <span class="ln-tool-label">Theme</span>
    </button>
    <div v-if="open" class="ln-pop" role="menu" aria-label="Colour theme">
      <button
        v-for="theme in THEMES"
        :key="theme.id"
        type="button"
        role="menuitemradio"
        :aria-checked="choice === theme.id ? 'true' : 'false'"
        class="ln-pop-item"
        @click="pick(theme.id)"
      >
        <span class="ln-swatch" :data-swatch="theme.id" aria-hidden="true"></span>
        <span class="ln-pop-text"><strong>{{ theme.label }}</strong><small>{{ theme.note }}</small></span>
      </button>
    </div>
  </div>
</template>
