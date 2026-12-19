// Cache only the app shell. Captured content never enters Cache Storage.
const prefix = 'voiceinvoice-mobile:' + self.registration.scope + ':';
const cache = prefix + '1';
const shell = [
  './',
  'index.html',
  'app.mjs',
  'transfer.mjs',
  'style.css',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
].map((path) => new URL(path, self.registration.scope).href);
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cache).then((store) => store.addAll(shell)));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith(prefix) && key !== cache) await caches.delete(key);
      await self.clients.claim();
    })()
  );
});
self.addEventListener('fetch', (event) => {
  if (event.request.method === 'GET' && shell.includes(event.request.url))
    event.respondWith(
      caches
        .open(cache)
        .then(async (store) => (await store.match(event.request)) ?? fetch(event.request))
    );
});
