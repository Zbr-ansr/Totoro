const CACHE_NAME = 'totoro-v10';
const CORE_FILES = [
  './',
  './index.html',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

const LIB_BASE = 'https://www.gstatic.com/firebasejs/10.13.2/';
const LIBS = ['app', 'auth', 'firestore'].map(n => `${LIB_BASE}firebase-${n}-compat.js`);

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await cache.addAll(CORE_FILES.map(u => new Request(u, { cache: 'reload' })));
      // Best effort: a failed library download must not block the update.
      await Promise.all(LIBS.map(u =>
        fetch(u, { mode: 'no-cors' }).then(res => cache.put(u, res)).catch(() => {})));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    // Other apps share this address, so only Totoro's own old caches go.
    caches.keys().then(names =>
      Promise.all(names.filter(n => n.startsWith('totoro-') && n !== CACHE_NAME).map(n => caches.delete(n)))
    )
  );
  self.clients.claim();
});

// cache-first, falling back to network, so the app works fully offline.
// Only the app's own files and the Firebase library: sign-in and cloud traffic
// must always go to the network.
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = event.request.url;
  if (!url.startsWith(self.registration.scope) && !url.startsWith(LIB_BASE)) return;
  event.respondWith(
    caches.match(event.request).then(cached =>
      cached || fetch(event.request).then(res => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        return res;
      }).catch(() => cached)
    )
  );
});
