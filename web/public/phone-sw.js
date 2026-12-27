/*
 * Command Center phone service worker.
 * Registers on secure contexts (HTTPS or localhost). Handles Web Push so the phone can be
 * alerted even when the tab is closed, and focuses/opens the phone page when a notification
 * is tapped. On plain LAN HTTP the phone page falls back to in-page banners, chime, vibration
 * and background keep-alive audio.
 */
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    let text = "";
    try {
      text = event.data ? event.data.text() : "";
    } catch {
      /* ignore */
    }
    data = { title: "Command Center", body: text };
  }
  const title = data.title || "Command Center";
  const options = {
    body: data.body || "",
    icon: "/phone-icon-192.png",
    badge: "/phone-icon-192.png",
    tag: data.tag || "command-center",
    renotify: true,
    data: { url: data.url || "/phone" },
  };
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, options),
      self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((all) => {
          for (const client of all) {
            try {
              client.postMessage({ type: "command-center-push", title, body: options.body, tag: options.tag });
            } catch {
              /* ignore */
            }
          }
        })
        .catch(() => undefined),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/phone";
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of all) {
        if (client.url.includes("/phone")) {
          await client.focus();
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
