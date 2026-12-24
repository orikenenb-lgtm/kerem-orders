/* Published as /kerem-orders/sw.js when the service worker has to go (docs/ROLLBACK.md).
 *
 * A browser looks for a new sw.js whenever a page of the site opens, also when the
 * page itself came from the old worker. This one takes over at once, deletes what
 * the old one kept and removes itself. It has no "fetch" listener, so from then on
 * every request goes to the network, as if there had never been a worker. */
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => event.waitUntil((async () => {
  try {
    // Only ours: other sites of the owner share this address.
    for (const name of await caches.keys()) if (/^kt-(static|photo|html)-/.test(name)) await caches.delete(name);
  } finally {
    await self.registration.unregister();
  }
})()));
