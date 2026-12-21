<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

// Reading comfort: text size, motion, contrast and spacing. Kept in localStorage
// ("comfort"); Base.astro applies it before first paint, this menu only changes it.
type TextSize = "normal" | "large" | "larger";
interface Comfort {
  text: TextSize;
  motion: boolean;
  contrast: boolean;
  spacing: boolean;
}

const plain: Comfort = { text: "normal", motion: false, contrast: false, spacing: false };
const open = ref(false);
const prefs = ref<Comfort>({ ...plain });
const button = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const sizes: [TextSize, string][] = [
  ["normal", "Normal"],
  ["large", "Large"],
  ["larger", "Larger"],
];

function apply(value: Comfort) {
  const root = document.documentElement;
  if (value.text === "normal") delete root.dataset.text;
  else root.dataset.text = value.text;
  if (value.motion) root.dataset.motion = "less";
  else delete root.dataset.motion;
  if (value.contrast) root.dataset.contrast = "more";
  else delete root.dataset.contrast;
  if (value.spacing) root.dataset.spacing = "wide";
  else delete root.dataset.spacing;
}

onMounted(() => {
  try {
    const saved = JSON.parse(localStorage.getItem("comfort") || "null");
    if (saved && typeof saved === "object") prefs.value = { ...plain, ...saved };
  } catch {}
  document.addEventListener("click", outside);
  document.addEventListener("keydown", onKey);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", outside);
  document.removeEventListener("keydown", onKey);
});

watch(
  prefs,
  (value) => {
    apply(value);
    try {
      const changed = JSON.stringify(value) !== JSON.stringify(plain);
      if (changed) localStorage.setItem("comfort", JSON.stringify(value));
      else localStorage.removeItem("comfort");
    } catch {
      // Private mode: the choice lasts for this page only.
    }
  },
  { deep: true },
);

async function toggle() {
  open.value = !open.value;
  if (open.value) {
    await nextTick();
    panel.value?.querySelector<HTMLElement>("input:checked, input")?.focus();
  }
}

function close(focusButton = false) {
  if (!open.value) return;
  open.value = false;
  if (focusButton) button.value?.focus();
}

function outside(event: MouseEvent) {
  const target = event.target as Node;
  if (!open.value || panel.value?.contains(target) || button.value?.contains(target)) return;
  close();
}

function onKey(event: KeyboardEvent) {
  if (event.key === "Escape") close(true);
}

function reset() {
  prefs.value = { ...plain };
}
</script>

<template>
  <div class="relative">
    <button
      ref="button"
      type="button"
      class="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-line bg-panel px-2.5 text-ink-soft transition-colors hover:text-ink"
      :aria-expanded="open"
      aria-controls="comfort-panel"
      title="Reading comfort: text size, motion, contrast"
      @click="toggle"
    >
      <span aria-hidden="true" class="font-display text-[0.95rem] font-bold leading-none">Aa</span>
      <span class="sr-only">Reading comfort</span>
    </button>
    <div
      v-show="open"
      id="comfort-panel"
      ref="panel"
      role="group"
      aria-labelledby="comfort-title"
      class="comfort-panel absolute right-0 z-50 mt-2 w-[min(18rem,calc(100vw-2rem))] rounded-xl border border-line bg-raised p-4 text-left text-ink shadow-[var(--shadow)]"
    >
      <p id="comfort-title" class="font-display text-base font-semibold">Reading comfort</p>
      <p class="mt-0.5 text-sm text-muted">Saved on this device.</p>
      <fieldset class="comfort-sizes mt-3">
        <legend class="text-sm font-semibold text-ink-soft">Text size</legend>
        <div class="mt-1.5 grid grid-cols-3 gap-1 rounded-lg border border-line bg-panel p-1">
          <label
            v-for="[value, label] in sizes"
            :key="value"
            class="comfort-size cursor-pointer rounded-md px-2 py-1.5 text-center text-sm font-semibold text-ink-soft"
            :class="{ 'is-on': prefs.text === value }"
          >
            <input v-model="prefs.text" class="sr-only" type="radio" name="comfort-text" :value="value" />
            {{ label }}
          </label>
        </div>
      </fieldset>
      <div class="mt-3 space-y-1">
        <label class="comfort-row flex cursor-pointer items-start gap-3 rounded-lg px-1 py-1.5">
          <input v-model="prefs.motion" type="checkbox" class="mt-1 size-4 shrink-0 accent-[var(--brand)]" />
          <span><span class="block text-sm font-semibold">Less motion</span><span class="block text-xs text-muted">No fades, slides or smooth scrolling.</span></span>
        </label>
        <label class="comfort-row flex cursor-pointer items-start gap-3 rounded-lg px-1 py-1.5">
          <input v-model="prefs.contrast" type="checkbox" class="mt-1 size-4 shrink-0 accent-[var(--brand)]" />
          <span><span class="block text-sm font-semibold">More contrast</span><span class="block text-xs text-muted">Brighter text, clearer borders, underlined links.</span></span>
        </label>
        <label class="comfort-row flex cursor-pointer items-start gap-3 rounded-lg px-1 py-1.5">
          <input v-model="prefs.spacing" type="checkbox" class="mt-1 size-4 shrink-0 accent-[var(--brand)]" />
          <span><span class="block text-sm font-semibold">Easier reading</span><span class="block text-xs text-muted">More space between lines, words and letters.</span></span>
        </label>
      </div>
      <div class="mt-3 flex justify-between gap-2 border-t border-line pt-3">
        <button type="button" class="rounded-lg px-2.5 py-1.5 text-sm font-semibold text-ink-soft hover:bg-panel-2 hover:text-ink" @click="reset">Reset</button>
        <button type="button" class="rounded-lg bg-brand px-3 py-1.5 text-sm font-bold text-brand-ink hover:brightness-110" @click="close(true)">Done</button>
      </div>
    </div>
  </div>
</template>
