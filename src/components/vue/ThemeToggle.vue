<script setup lang="ts">
import { onMounted, ref } from "vue";

// Dark is the default. The choice is kept in localStorage; Base.astro applies it
// before first paint, this button only flips it.
const light = ref(false);

onMounted(() => {
  light.value = document.documentElement.dataset.theme === "light";
});

function toggle() {
  light.value = !light.value;
  const theme = light.value ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light.value ? "#f6f7f9" : "#0a0b0f");
  try {
    localStorage.setItem("theme", theme);
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}
</script>

<template>
  <button
    type="button"
    class="inline-flex size-9 items-center justify-center rounded-lg border border-line bg-panel text-ink-soft transition-colors hover:text-ink"
    :aria-pressed="light"
    :title="light ? 'Switch to dark mode' : 'Switch to light mode'"
    @click="toggle"
  >
    <span class="sr-only">Light mode</span>
    <svg v-if="light" aria-hidden="true" viewBox="0 0 24 24" class="size-[18px]" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
    <svg v-else aria-hidden="true" viewBox="0 0 24 24" class="size-[18px]" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
    </svg>
  </button>
</template>
