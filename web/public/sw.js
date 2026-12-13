// Offline support.
//
// The app shell and the UF series are cached on install, so the page opens and
// every chart and date works with no connection at all. Requests to the data
// API go to the network first and are never cached: a stale price is worse
// than no price, and the bundled series already answers when the network does
// not.
//
// The page itself is an exception to caching first. Its <script> tag names a
// content-hashed bundle, so a cached page from an older deploy asks for a file
// that no longer exists and renders nothing at all. The page therefore goes to
// the network first and falls back to the cache only when there is no network,
// which is the case the cache is actually for.
//
// The two series follow the same rule, for a different reason: they change
// every day. Served cache-first, an installed app kept opening with whatever
// copy it cached on its first visit (September 2026 for some phones) and only
// refreshed it in the background, so the dollar it showed was as old as the
// install. They are revalidated against the server on every load (a cheap 304
// when nothing changed) and fall back to the cache only with no network.
const VERSION = "tickers-v5";
const SERIES = ["/uf_daily.txt", "/usd_daily.txt"];
const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./uf_daily.txt",
  "./usd_daily.txt",
  "./icons/icon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** A request for the document itself, however the browser phrases it. */
const isPage = (request, url) =>
  request.mode === "navigate" ||
  url.pathname.endsWith("/") ||
  url.pathname.endsWith("/index.html");

/** One of the bundled daily series, which must never be served stale. */
const isSeries = (url) => SERIES.some((name) => url.pathname.endsWith(name));

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // the data API handles its own failures

  if (isPage(request, url)) {
    event.respondWith(
      fetch(request)
        .then((fresh) => {
          // Only a real page is worth keeping. Caching an error page would
          // leave the offline fallback showing that error forever.
          if (fresh.ok) {
            const copy = fresh.clone();
            void caches.open(VERSION).then((c) => c.put("./index.html", copy));
          }
          return fresh;
        })
        .catch(() => caches.match("./index.html").then((page) => page ?? Response.error())),
    );
    return;
  }

  if (isSeries(url)) {
    event.respondWith(
      // "no-cache" revalidates past the browser's HTTP cache, which would
      // otherwise answer with its own copy for up to ten minutes.
      fetch(request, { cache: "no-cache" })
        .then((fresh) => {
          if (fresh.ok) {
            const copy = fresh.clone();
            void caches.open(VERSION).then((c) => c.put(request, copy));
            return fresh;
          }
          return caches.match(request).then((hit) => hit ?? fresh);
        })
        .catch(() => caches.match(request).then((hit) => hit ?? Response.error())),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit !== undefined) {
        // Refresh in the background so the next load is current.
        void fetch(request)
          .then((fresh) => caches.open(VERSION).then((c) => c.put(request, fresh.clone())))
          .catch(() => {});
        return hit;
      }
      return fetch(request)
        .then((fresh) => {
          const copy = fresh.clone();
          void caches.open(VERSION).then((c) => c.put(request, copy));
          return fresh;
        })
        .catch(() => caches.match("./index.html").then((page) => page ?? Response.error()));
    }),
  );
});
