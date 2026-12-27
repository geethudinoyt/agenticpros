/*
 * Command Center phone service worker.
 * Only registers on secure contexts (HTTPS or localhost); on plain LAN HTTP the phone
 * page falls back to in-page banners, chime, vibration and background keep-alive audio.
 */
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of all) {
        if (client.url.includes("/phone")) {
          await client.focus();
          return;
        }
      }
      await self.clients.openWindow("/phone");
    })(),
  );
});
