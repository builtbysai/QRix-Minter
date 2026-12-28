// QRix Minter service worker.
//
// QRix lives under /QRix-Minter/ on a shared origin (builtbysai.com) with
// other apps. This worker therefore:
// - only deletes caches whose names start with "qrix-" (its own, versioned),
// - only intercepts GET requests inside its own scope,
// - precaches the app shell plus the hashed assets the shell references, so
//   a cold offline load works after the first visit.
const CACHE = 'qrix-v5';
const CACHE_PREFIX = 'qrix-';
const ROOT = '/QRix-Minter/';
const CORE = [
  ROOT,
  `${ROOT}manifest.webmanifest`,
  `${ROOT}icon.svg`,
  `${ROOT}icon-192.png`,
  `${ROOT}icon-512.png`,
  `${ROOT}qrix-mascot.svg`,
  `${ROOT}final-polish.css`,
  `${ROOT}final-polish.js`,
  `${ROOT}privacy.html`,
];

async function precacheShell(cache) {
  await cache.addAll(CORE);
  try {
    const response = await fetch(ROOT, { cache: 'reload' });
    if (!response.ok) return;
    const html = await response.text();
    const assetUrls = new Set();
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const url = new URL(match[1], self.location.origin);
      if (url.origin === self.location.origin && url.pathname.startsWith(ROOT)) {
        assetUrls.add(url.pathname);
      }
    }
    await Promise.all(
      [...assetUrls].map(async (path) => {
        try {
          await cache.add(path);
        } catch {
          // A missing optional asset must not fail installation.
        }
      }),
    );
    // Lazily imported chunks (the decoder) are referenced from the main
    // bundle, not the HTML. Discover and precache them too, or the first
    // offline load would render without its verification engine.
    for (const path of [...assetUrls].filter((asset) => asset.endsWith('.js'))) {
      try {
        const bundle = await (await fetch(path)).text();
        const chunks = new Set([...bundle.matchAll(/["'`](?:\.\/)?([A-Za-z0-9_-]+\.js)["'`]/g)].map((m) => `assets/${m[1]}`));
        await Promise.all(
          [...chunks].map(async (chunk) => {
            try {
              await cache.add(`${ROOT}${chunk}`);
            } catch {
              // optional chunk; runtime caching will fill it in
            }
          }),
        );
      } catch {
        // bundle unreadable; CORE plus runtime cache still apply
      }
    }
  } catch {
    // Offline during install: CORE is cached, assets fill in on next visit.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(precacheShell)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(ROOT)) return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(async () => {
        const hit = await caches.match(event.request, { ignoreSearch: true });
        if (hit) return hit;
        if (event.request.mode === 'navigate') {
          const shell = await caches.match(ROOT);
          if (shell) return shell;
        }
        return new Response('QRix is offline and this file is not cached yet.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain' },
        });
      }),
  );
});
