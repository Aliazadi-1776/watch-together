// The room is live. Only the public, self-contained offline page belongs here.
const cacheName = 'watch-together-offline-v1';
const root = new URL(self.registration.scope);
const offline = new URL('pwa/offline.html', root).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const page = await fetch(offline, { cache: 'reload', credentials: 'omit', redirect: 'error' });
    if (!page.ok || !page.headers.get('content-type')?.startsWith('text/html')) throw Error('offline page unavailable');
    const cache = await caches.open(cacheName);
    await cache.put(offline, page);
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => /^watch-together-offline-v\d+$/.test(k) && k !== cacheName)
      .map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== root.origin || url.pathname !== root.pathname) return;
  event.respondWith(fetch(request).catch(async () =>
    (await caches.match(offline, { cacheName })) || Response.error()
  ));
});
