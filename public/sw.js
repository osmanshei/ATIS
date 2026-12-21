const CACHE_PREFIX = "atis-static-";
const CACHE_NAME = "atis-static-v1";
const OFFLINE_URL = "/offline.html";
const OFFLINE_ATTENDANCE_URL = "/offline/attendance";
const PRECACHE_URLS = [
  OFFLINE_URL,
  OFFLINE_ATTENDANCE_URL,
  "/manifest.webmanifest",
  "/atis-pwa-icon.svg",
  "/atis-logo.svg",
];
const CACHEABLE_PUBLIC_PATHS = PRECACHE_URLS.filter(
  (path) => path !== OFFLINE_ATTENDANCE_URL,
);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isPublicStaticAsset(url) {
  return (
    url.pathname.startsWith("/_next/static/") ||
    CACHEABLE_PUBLIC_PATHS.includes(url.pathname)
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate" && url.pathname === OFFLINE_ATTENDANCE_URL) {
    const cacheKey = new Request(new URL(OFFLINE_ATTENDANCE_URL, self.location.origin).toString());
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(cacheKey, response.clone());
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(cacheKey);
          if (cached) return cached;
          const fallback = await caches.match(OFFLINE_URL);
          return fallback || Response.error();
        }),
    );
    return;
  }

  // Never cache authenticated pages, API responses, Supabase data, or user files.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(OFFLINE_URL).then((cached) => cached || Response.error()),
      ),
    );
    return;
  }

  // Only immutable Next.js build assets and explicitly public shell assets are cached.
  if (isPublicStaticAsset(url)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then(async (response) => {
          if (response.ok) {
            const copy = response.clone();
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, copy);
          }
          return response;
        });
      }),
    );
  }
});
