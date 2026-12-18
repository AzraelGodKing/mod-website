/*
 * Lantern's offline copy. Pages, styles, and scripts are fetched fresh when
 * the network answers and kept for when it does not, so solo play still opens
 * offline. The shared table (/api/) always goes to the network.
 */
const CACHE = "__CACHE__";
// Written by site/build/static.mjs at build time.
const SHELL = __SHELL__;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  const fetched = fetch(request).then((response) => {
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
    }
    return response;
  });
  event.respondWith(
    fetched.catch(() => caches.match(request, { ignoreSearch: true })
      .then((hit) => hit || caches.match("/index.html"))),
  );
});
