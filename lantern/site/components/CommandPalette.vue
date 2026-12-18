<script setup>
// Ctrl+K / Cmd+K: jump to any module or action on this screen.
// Each item names a selector; choosing it clicks that control, so the page's own handlers run.
import { computed, nextTick, onMounted, ref } from "vue";

const props = defineProps({ items: { type: Array, default: () => [] } });
const dialog = ref(null);
const input = ref(null);
const query = ref("");
const active = ref(0);
const available = ref([]);

function usable(item) {
  const el = document.querySelector(item.selector);
  if (!el || el.closest("[hidden]") || el.disabled) return false;
  return el.getClientRects().length > 0 || el.closest(".ln-rail");
}

const shown = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return available.value;
  return available.value.filter((item) => `${item.label} ${item.group} ${item.hint || ""}`.toLowerCase().includes(q));
});

async function openPalette() {
  available.value = props.items.filter(usable);
  query.value = "";
  active.value = 0;
  if (!dialog.value.open) dialog.value.showModal();
  await nextTick();
  input.value?.focus();
}

function choose(item) {
  if (!item) return;
  dialog.value.close();
  const el = document.querySelector(item.selector);
  el?.click();
  if (el && item.focus) el.focus();
}

function onKey(event) {
  if (event.key === "ArrowDown") { active.value = Math.min(shown.value.length - 1, active.value + 1); event.preventDefault(); }
  else if (event.key === "ArrowUp") { active.value = Math.max(0, active.value - 1); event.preventDefault(); }
  else if (event.key === "Enter") { choose(shown.value[active.value]); event.preventDefault(); }
  else if (event.key === "Escape") { dialog.value.close(); event.preventDefault(); event.stopPropagation(); }
}

onMounted(() => {
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
      event.preventDefault();
      event.stopPropagation();
      if (dialog.value.open) dialog.value.close();
      else openPalette();
    }
  }, true);
  document.addEventListener("click", (event) => {
    if (event.target.closest?.("[data-palette-open]")) openPalette();
  });
});
</script>

<template>
  <dialog ref="dialog" class="ln-palette" aria-label="Jump to" @click.self="dialog.close()">
    <div class="ln-palette-box">
      <label class="ln-palette-field">
        <span class="sr-only">Jump to</span>
        <svg class="ln-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
        <input ref="input" v-model="query" type="text" placeholder="Jump to a module or action" autocomplete="off" spellcheck="false" @input="active = 0" @keydown="onKey" />
        <kbd>Esc</kbd>
      </label>
      <ul class="ln-palette-list" role="listbox">
        <li v-for="(item, index) in shown" :key="item.selector + item.label" role="option" :aria-selected="index === active ? 'true' : 'false'">
          <button type="button" :class="{ 'is-active': index === active }" @mouseenter="active = index" @click="choose(item)">
            <span class="ln-palette-label">{{ item.label }}</span>
            <span class="ln-palette-group">{{ item.group }}</span>
            <kbd v-if="item.kbd">{{ item.kbd }}</kbd>
          </button>
        </li>
        <li v-if="!shown.length" class="ln-palette-empty">Nothing here matches.</li>
      </ul>
    </div>
  </dialog>
</template>
