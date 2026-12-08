/*
 * Baba's service worker: phone / computer notifications, an offline page, and fast loading of
 * Baba's own unchanging files. Pages and data always come fresh from the server (nothing private
 * is stored here).
 */
// Change the number when offline.html or the precached icons change, so phones fetch the new ones
const VERSION = "baba-v3";
// The app's fingerprinted files from past versions pile up; only the most recent ones are kept
const MAX_STATIC_FILES = 300;
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png", "/icons/badge-96.png"];
// Something shared into Baba from another app (Android Share menu), kept until Ask Baba picks it up
const SHARE_CACHE = "baba-share";
const MAX_SHARED_FILES = 5;
const MAX_SHARED_BYTES = 25 * 1024 * 1024; // per file, the same as attaching in Ask Baba

/** Keeps the shared text and files, then opens Ask Baba with them (/ask?share=id). */
async function receiveShare(request) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return Response.redirect("/ask", 303);
  }
  const id = self.crypto.randomUUID();
  const text = (name) => String(form.get(name) || "").slice(0, 10000);
  const files = form
    .getAll("files")
    .filter((f) => typeof f === "object" && f && f.size > 0 && f.size <= MAX_SHARED_BYTES)
    .slice(0, MAX_SHARED_FILES);
  const cache = await caches.open(SHARE_CACHE);
  // Only the latest share is kept
  await Promise.all((await cache.keys()).map((key) => cache.delete(key)));
  await Promise.all(
    files.map((file, i) =>
      cache.put(
        `/share-target/${id}/file/${i}`,
        new Response(file, { headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(file.name || `shared-${i + 1}`) } }),
      ),
    ),
  );
  const meta = { title: text("title"), text: text("text"), url: text("url"), files: files.length, at: Date.now() };
  await cache.put(`/share-target/${id}/meta`, new Response(JSON.stringify(meta), { headers: { "Content-Type": "application/json" } }));
  return Response.redirect(`/ask?share=${id}`, 303);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION && key !== SHARE_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === "POST" && url.pathname === "/share-target") {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== "GET") return;

  // Pages: always from the server; the offline page when there's no connection
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL).then((page) => page || Response.error())));
    return;
  }

  // Baba's own files with a fingerprint in the name never change: keep a copy for instant loading
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(VERSION).then((cache) =>
        cache.match(request).then(
          (cached) =>
            cached ||
            fetch(request).then((response) => {
              if (response.ok) event.waitUntil(cache.put(request, response.clone()).then(() => trimStatic(cache)));
              return response;
            }),
        ),
      ),
    );
    return;
  }

  // Icons keep their names when they change: show the copy straight away, and fetch a fresh one for next time
  if (url.pathname.startsWith("/icons/")) {
    const cache = caches.open(VERSION);
    const fresh = cache.then((c) =>
      fetch(request).then((response) => (response.ok ? c.put(request, response.clone()).then(() => response) : response)),
    );
    // The worker stays awake until the fresh copy is saved, even after the cached one was shown
    event.waitUntil(fresh.catch(() => undefined));
    event.respondWith(
      cache
        .then((c) => c.match(request))
        .then((cached) => cached || fresh)
        .catch(() => Response.error()),
    );
  }
});

/** Keeps only the most recent app files (a cache lists its entries oldest first). */
async function trimStatic(cache) {
  const keys = (await cache.keys()).filter((key) => new URL(key.url).pathname.startsWith("/_next/static/"));
  const extra = keys.length - MAX_STATIC_FILES;
  if (extra > 0) await Promise.all(keys.slice(0, extra).map((key) => cache.delete(key)));
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Baba", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Baba";
  // Baba waiting for an OK: Approve / Decline right on the notification (Android and computers;
  // iPhone shows the notification without buttons and opens the chat when tapped)
  const approval =
    data.approval && typeof data.approval.conversationId === "string" && typeof data.approval.toolUseId === "string" ? data.approval : null;
  const badge = typeof data.badge === "number" && data.badge > 0 ? data.badge : undefined;
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body: data.body || "",
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        tag: data.tag || undefined,
        renotify: Boolean(data.tag),
        requireInteraction: Boolean(approval),
        actions: approval
          ? [
              { action: "approve", title: "Approve" },
              { action: "decline", title: "Decline" },
            ]
          : [],
        data: { url: data.url || "/ask", approval },
        timestamp: Date.now(),
      }),
      // A number (things waiting for you) or a dot on the app icon until Baba is opened, where the phone supports it
      self.navigator && "setAppBadge" in self.navigator ? self.navigator.setAppBadge(badge).catch(() => {}) : null,
    ]),
  );
});

/** Answers an approval from the notification's buttons. The server checks the sign-in and permissions as usual. */
async function answerApproval(approval, allow, url) {
  let ok = false;
  let message = "";
  try {
    const response = await fetch("/api/baba/confirm", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId: approval.conversationId, toolUseId: approval.toolUseId, workspaceId: approval.workspaceId, allow }),
    });
    ok = response.ok;
    if (!ok) message = ((await response.json().catch(() => ({}))) || {}).error || "";
  } catch {
    ok = false;
  }
  const tag = `answer-${approval.toolUseId}`;
  if (ok) {
    await self.registration.showNotification(allow ? "Approved" : "Declined", {
      body: allow ? "Baba is carrying on." : "Baba won't do that.",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      tag,
      data: { url },
      silent: true,
    });
    // Quietly tidy the confirmation away after a few seconds
    await new Promise((resolve) => setTimeout(resolve, 4000));
    (await self.registration.getNotifications({ tag })).forEach((n) => n.close());
  } else {
    await self.registration.showNotification(allow ? "Couldn't approve" : "Couldn't decline", {
      body: `${message ? `${message} ` : ""}Tap to open Baba and answer there.`.slice(0, 240),
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      tag,
      data: { url },
    });
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = new URL(data.url || "/ask", self.location.origin).href;
  if (data.approval && (event.action === "approve" || event.action === "decline")) {
    event.waitUntil(answerApproval(data.approval, event.action === "approve", data.url || "/ask"));
    return;
  }
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      // Use Baba if it's already open, otherwise open it
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(target);
      await open.focus();
      // Ask the open app to go there itself (no reload); if it doesn't answer, load the page
      const answered = await new Promise((resolve) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolve(false), 1000);
        channel.port1.onmessage = () => {
          clearTimeout(timer);
          resolve(true);
        };
        open.postMessage({ type: "baba-open", url: target }, [channel.port2]);
      });
      if (!answered && "navigate" in open) await open.navigate(target).catch(() => self.clients.openWindow(target));
    }),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") self.skipWaiting();
});
