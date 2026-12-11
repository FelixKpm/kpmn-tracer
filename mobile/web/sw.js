// Offline-Cache für die Web-Version (PWA). In der Android-App wird er nicht benutzt.
const CACHE = 'kpmn-mobile-v1';
const FILES = ['./', 'index.html', 'tracer.html', 'css/app.css', 'css/tracer.css', 'js/core.js', 'js/render.js',
  'js/tracer.js', 'js/bridge.js', 'js/studio-home.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'scorecard/studio.html', 'scorecard/themes.js'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // Netz zuerst (Updates), sonst Cache
  e.respondWith(fetch(e.request).then((r) => { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); return r; })
    .catch(() => caches.match(e.request)));
});
