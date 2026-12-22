/* Kod Yaddaşım: keeps the app shell available offline.
   The page itself is fetched from the network first so updates show up at once;
   Firebase, fonts and the AI model are left to the browser's own cache. */
/* v2: the new icon (barcode M) replaces the KY one; v3: new manifest, privacy page */
const CACHE = 'ky-shell-v3';
const SHELL = ['./', './index.html', './manifest.webmanifest', './mexfilik.html', './icon-192.png', './icon-512.png', './icon-maskable-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(res => {
      /* only the app itself is kept as the offline page, never the privacy page */
      const app = /\/(index\.html)?$/.test(new URL(req.url).pathname);
      if (app && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put('./index.html', copy)); }
      return res;
    }).catch(() => caches.match(req).then(hit => hit || caches.match('./index.html'))));
    return;
  }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req)));
});
