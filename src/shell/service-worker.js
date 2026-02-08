const SW_VERSION = "phase4-ui-v1";
const BOOT_CACHE = `web-kernel-boot-${SW_VERSION}`;
const IMMUTABLE_CACHE = `web-kernel-immutable-${SW_VERSION}`;
const CHANNEL_CACHE = `web-kernel-channel-${SW_VERSION}`;
const CACHE_PREFIX = "web-kernel-";

const BOOT_ASSETS = ["/", "/index.html", "/shell/loader.js", "/worker/kernel.worker.js", "/shared/ipc.js"];

function isSameOrigin(url) {
  return url.origin === self.location.origin;
}

function isDigestAsset(url) {
  return url.pathname.includes("/sha256/");
}

function isChannelPointer(url) {
  return url.pathname.startsWith("/channels/") && url.pathname.endsWith(".json");
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }

  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
  }
  return response;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    throw error;
  }
}

async function warmCache(cacheName, urls) {
  const cache = await caches.open(cacheName);
  const normalized = Array.from(new Set(urls)).filter((value) => typeof value === "string" && value.length > 0);
  await Promise.all(
    normalized.map(async (value) => {
      const targetUrl = new URL(value, self.location.origin);
      if (!isSameOrigin(targetUrl)) {
        return;
      }

      const request = new Request(targetUrl.toString(), {
        method: "GET",
        cache: "reload",
      });
      const response = await fetch(request);
      if (response.ok) {
        await cache.put(request, response.clone());
      }
    }),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      await warmCache(BOOT_CACHE, BOOT_ASSETS);
      self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const validCaches = new Set([BOOT_CACHE, IMMUTABLE_CACHE, CHANNEL_CACHE]);
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && !validCaches.has(key))
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);
  if (!isSameOrigin(url)) {
    return;
  }

  if (isDigestAsset(url)) {
    event.respondWith(cacheFirst(request, IMMUTABLE_CACHE));
    return;
  }

  if (isChannelPointer(url)) {
    event.respondWith(networkFirst(request, CHANNEL_CACHE));
    return;
  }

  const isBootAsset = BOOT_ASSETS.some((asset) => {
    const bootUrl = new URL(asset, self.location.origin);
    return bootUrl.pathname === url.pathname;
  });
  if (isBootAsset) {
    event.respondWith(networkFirst(request, BOOT_CACHE));
  }
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") {
    return;
  }

  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }

  if (data.type === "WARM_PACKAGE_CACHE") {
    const immutableUrls = Array.isArray(data.immutableUrls) ? data.immutableUrls : [];
    const mutableUrls = Array.isArray(data.mutableUrls) ? data.mutableUrls : [];
    const bootUrls = Array.isArray(data.bootUrls) ? data.bootUrls : [];

    event.waitUntil(
      Promise.all([
        warmCache(IMMUTABLE_CACHE, immutableUrls),
        warmCache(CHANNEL_CACHE, mutableUrls),
        warmCache(BOOT_CACHE, bootUrls),
      ]),
    );
  }
});
