// Opens instantly from the saved copy, then fetches the newest version. The page checks for updates itself (x-fresh). Never touches Notion requests.
const CACHE = "logbook-v1", FILES = ["./", "manifest.webmanifest", "icon-192.png", "apple-touch-icon.png"];
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))); });
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || e.request.headers.has("x-fresh") || new URL(e.request.url).origin !== location.origin) return;
  // The photo reader is large and never changes under this address, so it's fetched once
  if (new URL(e.request.url).pathname.includes('/ocr/')) return e.respondWith(caches.open('logbook-ocr-1').then((c) => c.match(e.request, { ignoreSearch: true })).then((hit) => hit || fetch(e.request)));
  const fresh = caches.open(CACHE).then((c) => fetch(e.request, { cache: "no-cache" }).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; }));
  e.waitUntil(fresh.catch(() => {}));
  e.respondWith(caches.open(CACHE).then((c) => c.match(e.request, { ignoreSearch: true })).then((hit) => hit || fresh));
});
