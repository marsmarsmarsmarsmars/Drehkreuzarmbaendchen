// Service Worker: macht die App offline-fähig (PWA, Install auf Android).
//
// Runde 7 (Punkt 35): Zusätzlich werden GET-/api-Antworten (Lesedaten wie
// Dashboard-/Personenlisten) im Cache gehalten – Netzwerk hat Vorrang
// (network-first), der Cache dient als Fallback, wenn die API offline
// nicht erreichbar ist. Schreib-Operationen offline laufen über die
// IndexedDB-Queue in src/services/offlineQueue.js (nicht über den SW).
const CACHE = "drehkreuz-armbaendchen-v2";
const API_CACHE = "drehkreuz-api-v1";
const PRECACHE = ["/", "/index.html", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE && k !== API_CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);

  // API-Lesedaten: network-first, Cache nur als Offline-Fallback.
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches
            .open(API_CACHE)
            .then((cache) => cache.put(event.request, copy))
            .catch(() => {});
          return response;
        })
        .catch(() => caches.match(event.request).then((cached) => cached || Response.error()))
    );
    return;
  }

  // Statische Assets: network-first mit Cache-Fallback.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        caches
          .open(CACHE)
          .then((cache) => cache.put(event.request, copy))
          .catch(() => {});
        return response;
      })
      .catch(() =>
        caches.match(event.request).then(
          (cached) => cached || caches.match("/index.html") || Response.error()
        )
      )
  );
});
