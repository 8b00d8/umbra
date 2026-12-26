// Runs on the phone beside the page: shows notifications, and opens the app when the Mac cannot be reached.
const SHELL = "umbra-1";
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(SHELL).then((c) => c.addAll(["/", "/app.js", "/app.css", "/icon.png"]))); });
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/") || url.pathname === "/app.webmanifest") return;
  const key = e.request.mode === "navigate" ? "/" : url.pathname;
  // What is kept is shown when the answer takes too long, as in a Wi-Fi without internet. The new version still arrives behind it.
  const fresh = (async () => { const res = await fetch(e.request); if (res.ok) await (await caches.open(SHELL)).put(key, res.clone()); return res; })();
  e.waitUntil(fresh.catch(() => {}));
  e.respondWith((async () => {
    const old = await (await caches.open(SHELL)).match(key);
    if (!old) return fresh;
    const res = await Promise.race([fresh.catch(() => null), new Promise((r) => setTimeout(r, 3500, null))]);
    return res?.ok ? res : old;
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
