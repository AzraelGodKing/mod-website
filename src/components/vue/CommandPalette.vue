<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { turnstileSitekey } from "../../data/turnstile-sitekey";
import type { SearchEntry } from "../../data/search-index";
import { answerBlocks, rankMods } from "./palette-logic";

const props = defineProps<{ game?: string }>();

interface Source {
  title: string;
  url: string;
}
interface AskState {
  question: string;
  status: "idle" | "loading" | "done" | "error";
  answer: string;
  sources: Source[];
  error: string;
}

const dialog = ref<HTMLDialogElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
const list = ref<HTMLElement | null>(null);
const query = ref("");
const mode = ref<"search" | "ask">("search");
const index = ref<SearchEntry[] | null>(null);
const active = ref(0);
// A mod page passes its "game/slug", so questions there are about that mod first.
const askMod = ref<{ key: string; name: string } | null>(null);
const ask = ref<AskState>({ question: "", status: "idle", answer: "", sources: [], error: "" });
const isMac = ref(false);

const hits = computed(() => (index.value ? rankMods(index.value, query.value, props.game).slice(0, 7) : []));
// The last row is always "Ask the mods", so Enter on a question asks it.
const rowCount = computed(() => hits.value.length + (query.value.trim().length >= 3 ? 1 : 0));
const blocks = computed(() => answerBlocks(ask.value.answer));

async function loadIndex() {
  if (index.value) return;
  try {
    const res = await fetch("/search-index.json");
    index.value = res.ok ? await res.json() : [];
  } catch {
    index.value = [];
  }
}

async function open(
  options: { mode?: "search" | "ask"; query?: string; mod?: { key: string; name: string } | null; autoAsk?: boolean } = {},
) {
  mode.value = options.mode ?? "search";
  if (options.query !== undefined) query.value = options.query;
  askMod.value = options.mod ?? null;
  if (mode.value === "search" || options.query !== undefined) ask.value = { question: "", status: "idle", answer: "", sources: [], error: "" };
  if (!dialog.value?.open) dialog.value?.showModal();
  active.value = 0;
  loadIndex();
  await nextTick();
  input.value?.focus();
  if (options.autoAsk && query.value.trim().length >= 3) submitAsk();
  else input.value?.select();
}

function close() {
  dialog.value?.close();
}

function onKey(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (dialog.value?.open) close();
    else open();
  }
}

function onOpenEvent(event: Event) {
  const detail = (event as CustomEvent).detail ?? {};
  open(detail);
}

function move(step: number) {
  if (rowCount.value === 0) return;
  active.value = (active.value + step + rowCount.value) % rowCount.value;
  nextTick(() => list.value?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" }));
}

function choose() {
  if (mode.value === "ask") return submitAsk();
  const hit = hits.value[active.value];
  if (hit) {
    location.href = hit.u;
    return;
  }
  if (query.value.trim().length >= 3) startAsk();
}

function startAsk() {
  mode.value = "ask";
  submitAsk();
}

// ---- Turnstile, loaded only when someone first asks ----
let turnstileReady: Promise<void> | null = null;
let widgetId: string | undefined;
let pendingToken: ((token: string) => void) | null = null;
let pendingFail: ((error: Error) => void) | null = null;
const widget = ref<HTMLElement | null>(null);

function loadTurnstile(): Promise<void> {
  if (turnstileReady) return turnstileReady;
  turnstileReady = new Promise((resolve, reject) => {
    const w = window as unknown as Record<string, unknown>;
    if (w.turnstile) return resolve();
    w.onAskTurnstile = () => resolve();
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onAskTurnstile";
    script.async = true;
    script.onerror = () => {
      turnstileReady = null;
      reject(new Error("The spam check could not load."));
    };
    document.head.append(script);
  });
  return turnstileReady;
}

async function turnstileToken(): Promise<string> {
  await loadTurnstile();
  const turnstile = (window as unknown as { turnstile: any }).turnstile;
  return new Promise((resolve, reject) => {
    pendingToken = resolve;
    pendingFail = reject;
    if (widgetId === undefined) {
      widgetId = turnstile.render(widget.value, {
        sitekey: turnstileSitekey,
        action: "ask",
        appearance: "interaction-only",
        execution: "execute",
        callback: (token: string) => pendingToken?.(token),
        "error-callback": () => pendingFail?.(new Error("The spam check failed. Try again.")),
      });
    } else {
      turnstile.reset(widgetId);
    }
    turnstile.execute(widgetId);
  });
}

async function submitAsk() {
  const question = query.value.trim();
  if (question.length < 3 || ask.value.status === "loading") return;
  ask.value = { question, status: "loading", answer: "", sources: [], error: "" };
  try {
    const token = await turnstileToken();
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question, mod: askMod.value?.key, game: props.game, turnstileToken: token }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "Something went wrong. Try again in a moment.");
    ask.value = { question, status: "done", answer: body.answer ?? "", sources: body.sources ?? [], error: "" };
  } catch (error) {
    ask.value = { question, status: "error", answer: "", sources: [], error: (error as Error).message };
  }
}

watch(query, () => {
  active.value = 0;
  if (mode.value === "ask" && ask.value.status !== "loading") {
    ask.value = { ...ask.value, status: "idle" };
  }
});

onMounted(() => {
  isMac.value = /Mac|iPhone|iPad/.test(navigator.platform);
  document.addEventListener("keydown", onKey);
  document.addEventListener("palette:open", onOpenEvent);
  // /?q=words opens the search with those words (search engines and the 404 page use it).
  const q = new URLSearchParams(location.search).get("q");
  if (q) open({ query: q });
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKey);
  document.removeEventListener("palette:open", onOpenEvent);
});

const examples = [
  "How do I change the bait cooldown?",
  "Which 7 Days mods go on the server only?",
  "Does Strata work with Odyssey?",
];
</script>

<template>
  <button
    type="button"
    class="group inline-flex h-9 items-center gap-2 rounded-lg border border-line bg-panel px-2.5 text-sm text-muted transition-colors hover:border-faint hover:text-ink sm:w-56"
    aria-haspopup="dialog"
    @click="open()"
  >
    <svg aria-hidden="true" viewBox="0 0 24 24" class="size-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
    <span class="hidden sm:inline">Search or ask…</span>
    <span class="sr-only sm:hidden">Search mods</span>
    <kbd class="ml-auto hidden rounded border border-line bg-panel-2 px-1.5 py-0.5 font-sans text-[0.7rem] font-semibold text-faint sm:inline">{{ isMac ? "⌘" : "Ctrl" }} K</kbd>
  </button>

  <dialog
    ref="dialog"
    class="palette tw m-0 mx-auto mt-[10vh] w-[min(40rem,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-2xl border border-line bg-panel p-0 text-ink shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    aria-label="Search and ask"
    @click.self="close"
    @close="mode = 'search'"
  >
    <form class="flex items-center gap-3 border-b border-line px-4" @submit.prevent="choose">
      <svg aria-hidden="true" viewBox="0 0 24 24" class="size-5 shrink-0 text-faint" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <template v-if="mode === 'search'"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></template>
        <template v-else><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></template>
      </svg>
      <label for="palette-input" class="sr-only">{{ mode === "ask" ? "Ask a question about the mods" : "Search mods, or type a question" }}</label>
      <input
        id="palette-input"
        ref="input"
        v-model="query"
        type="text"
        autocomplete="off"
        spellcheck="false"
        :placeholder="mode === 'ask' ? (askMod ? `Ask about ${askMod.name}…` : 'Ask anything about the mods…') : 'Search mods, or type a question…'"
        class="h-14 w-full bg-transparent text-base text-ink outline-none placeholder:text-faint"
        role="combobox"
        aria-controls="palette-list"
        :aria-expanded="mode === 'search' && rowCount > 0"
        :aria-activedescendant="mode === 'search' && rowCount > 0 ? `palette-row-${active}` : undefined"
        @keydown.down.prevent="move(1)"
        @keydown.up.prevent="move(-1)"
      />
      <button type="button" class="rounded border border-line px-1.5 py-0.5 text-[0.7rem] font-semibold text-faint hover:text-ink" @click="close">Esc</button>
    </form>

    <div class="max-h-[60vh] overflow-y-auto">
      <!-- Search results -->
      <ul v-if="mode === 'search'" id="palette-list" ref="list" role="listbox" class="p-2">
        <li v-if="!query.trim()" class="px-3 py-2 text-xs font-bold tracking-[0.14em] text-faint uppercase">Try asking</li>
        <template v-if="!query.trim()">
          <li v-for="example in examples" :key="example">
            <button
              type="button"
              class="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm text-ink-soft hover:bg-panel-2 hover:text-ink"
              @click="query = example; startAsk()"
            >
              <span aria-hidden="true" class="text-brand">✦</span>{{ example }}
            </button>
          </li>
        </template>
        <li
          v-for="(hit, at) in hits"
          :id="`palette-row-${at}`"
          :key="hit.u"
          role="option"
          :aria-selected="active === at"
          :data-active="active === at"
        >
          <a
            :href="hit.u"
            class="flex items-center gap-3 rounded-lg px-3 py-2 no-underline"
            :class="active === at ? 'bg-panel-2' : ''"
            @mousemove="active = at"
          >
            <img v-if="hit.t" :src="hit.t" alt="" width="48" height="30" class="h-[30px] w-12 shrink-0 rounded object-cover" loading="lazy" />
            <span v-else aria-hidden="true" class="grid h-[30px] w-12 shrink-0 place-items-center rounded bg-panel-2 font-display font-bold text-muted">{{ hit.n.charAt(0) }}</span>
            <span class="min-w-0">
              <span class="block truncate font-display font-semibold text-ink">{{ hit.n }}</span>
              <span class="block truncate text-xs text-muted">{{ hit.g }} · {{ hit.c }} · {{ hit.s }}</span>
            </span>
          </a>
        </li>
        <li
          v-if="query.trim().length >= 3"
          :id="`palette-row-${hits.length}`"
          role="option"
          :aria-selected="active === hits.length"
          :data-active="active === hits.length"
        >
          <button
            type="button"
            class="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left"
            :class="active === hits.length ? 'bg-panel-2' : ''"
            @mousemove="active = hits.length"
            @click="startAsk"
          >
            <span aria-hidden="true" class="grid size-[30px] shrink-0 place-items-center rounded bg-brand/15 text-brand">✦</span>
            <span class="min-w-0">
              <span class="block font-semibold text-ink">Ask the mods: “{{ query.trim() }}”</span>
              <span class="block text-xs text-muted">Answers from the mod guides, changelogs and known issues</span>
            </span>
          </button>
        </li>
        <li v-if="index && query.trim() && hits.length === 0 && query.trim().length < 3" class="px-3 py-6 text-center text-sm text-muted">No mods match.</li>
      </ul>

      <!-- Ask the mods -->
      <section v-else class="px-5 py-4" aria-live="polite">
        <p v-if="askMod" class="mb-3 text-xs font-bold tracking-[0.14em] text-faint uppercase">About {{ askMod.name }}</p>
        <p v-if="ask.status === 'idle'" class="text-sm text-muted">Press Enter to ask. Answers come only from the mod pages, guides and changelogs, with links.</p>
        <div v-else-if="ask.status === 'loading'" class="space-y-2.5" role="status">
          <span class="sr-only">Finding an answer…</span>
          <div class="h-3 w-11/12 animate-pulse rounded bg-panel-2"></div>
          <div class="h-3 w-4/5 animate-pulse rounded bg-panel-2"></div>
          <div class="h-3 w-2/3 animate-pulse rounded bg-panel-2"></div>
        </div>
        <p v-else-if="ask.status === 'error'" class="text-sm text-red-400 light:text-red-700">{{ ask.error }}</p>
        <div v-else class="space-y-3 text-[0.95rem] leading-relaxed text-ink-soft">
          <template v-for="(block, at) in blocks" :key="at">
            <ul v-if="block.list" class="list-disc space-y-1 pl-5">
              <li v-for="(item, i) in block.list" :key="i">{{ item }}</li>
            </ul>
            <p v-else>{{ block.text }}</p>
          </template>
          <div v-if="ask.sources.length" class="border-t border-line pt-3">
            <p class="mb-2 text-xs font-bold tracking-[0.14em] text-faint uppercase">Sources</p>
            <ul class="flex flex-wrap gap-2">
              <li v-for="(source, i) in ask.sources" :key="source.url">
                <a :href="source.url" class="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel-2 px-2.5 py-1 text-xs font-semibold text-ink no-underline hover:border-faint">
                  <span class="text-faint">{{ i + 1 }}</span>{{ source.title }}
                </a>
              </li>
            </ul>
          </div>
          <p class="text-xs text-faint">AI answers can be wrong. Check the mod page before you change a server.</p>
        </div>
      </section>
    </div>

    <footer class="flex items-center justify-between gap-3 border-t border-line bg-raised px-4 py-2 text-xs text-faint">
      <span v-if="mode === 'search'"><kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>Enter</kbd> to open</span>
      <button v-else type="button" class="font-semibold hover:text-ink" @click="mode = 'search'; nextTick(() => input?.focus())">← Back to search</button>
      <span>Ask the mods uses Workers AI</span>
    </footer>
    <div ref="widget" class="flex justify-center empty:hidden"></div>
  </dialog>
</template>

<style scoped>
.palette[open] {
  animation: palette-in 140ms ease-out;
}
@keyframes palette-in {
  from {
    opacity: 0;
    transform: translateY(-6px) scale(0.985);
  }
}
@media (prefers-reduced-motion: reduce) {
  .palette[open] {
    animation: none;
  }
}
kbd {
  font-family: inherit;
}
</style>
