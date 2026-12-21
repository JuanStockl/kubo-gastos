/* Kubo Service Worker — Offline-first app shell cache */
const CACHE_NAME = 'kubo-shell-v5';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './assets/icons/icon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './src/styles/tokens.css',
  './src/styles/base.css',
  './src/styles/components.css',
  './src/app.js',
  './src/core/db.js',
  './src/core/eventBus.js',
  './src/core/format.js',
  './src/core/ledger.js',
  './src/core/moduleRegistry.js',
  './src/core/state.js',
  './src/core/seed.js',
  './src/ui/modal.js',
  './src/ui/charts.js',
  './src/ui/components.js',
  './src/ui/shell.js',
  './src/modules/dashboard/index.js',
  './src/modules/debts/liberation.js',
  './src/modules/debts/index.js',
  './src/modules/capture/sourceFilter.js',
  './src/modules/capture/textParser.js',
  './src/modules/capture/autoSync.js',
  './src/modules/settings/cloudSync.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        APP_SHELL_ASSETS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
        )
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Only cache same-origin requests; let external API calls (e.g. Apps Script bridge) go straight to network
  if (url.origin !== self.location.origin) return;

  // Navigation requests: serve cached index.html offline fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => caches.match('./index.html').then((r) => r || caches.match('./')))
    );
    return;
  }

  // Same-origin static assets: cache-first with safe background update
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
