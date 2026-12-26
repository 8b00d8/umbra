// Runs on the phone beside the page: shows notifications, and opens the app when the Mac cannot be reached.
const SHELL = "umbra-1";
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(SHELL).then((c) => c.addAll(["/", "/app.js", "/app.css", "/icon.png"]))); });
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname === "/app.webmanifest") return;
  const key = e.request.mode === "navigate" ? "/" : url.pathname;
  e.respondWith((async () => {
    const cache = await caches.open(SHELL);
    try {
      const res = await fetch(e.request, { signal: AbortSignal.timeout(8000) });
      if (res.ok) { await cache.put(key, res.clone()); return res; }
      return await cache.match(key) ?? res;
    } catch (error) { const old = await cache.match(key); if (old) return old; throw error; }
  })());
});
self.addEventListener("push", (e) => {
  let m = {}; try { m = e.data.json(); } catch { /* shown without details */ }
  e.waitUntil(Promise.all([
    self.registration.showNotification(m.title ?? "Umbra", { body: m.body ?? "Something needs you", tag: m.root ?? "umbra", icon: "/icon.png", data: { root: m.root ?? "" } }),
    self.navigator.setAppBadge?.(1).catch(() => {}),
  ]));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const root = e.notification.data?.root ?? "";
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (open) { await open.focus(); open.postMessage({ go: root }); } else await self.clients.openWindow(`/?go=${encodeURIComponent(root)}`);
  })());
});
