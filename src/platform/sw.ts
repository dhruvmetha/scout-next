import { PrecacheController } from 'workbox-precaching';
import { isPreview, storageName } from './identity';

declare const self: ServiceWorkerGlobalScope;

const cacheName = isPreview ? storageName('shell-v1') : 'scout-app-shell-v1';
const precache = new PrecacheController({ cacheName });
precache.precache(self.__WB_MANIFEST);

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { scope } = self.registration;
  const url = request.url === scope ? new URL('index.html', scope).href : request.url;
  if (request.method === 'GET' && precache.getCacheKeyForURL(url)) {
    event.respondWith(precache.matchPrecache(url).then((response) => response ?? fetch(request)));
  }
});

if (isPreview) {
  self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys().then((names) => Promise.all(names
      .filter((name) => name.startsWith(storageName('shell-')) && name !== cacheName)
      .map((name) => caches.delete(name)))));
  });
}
