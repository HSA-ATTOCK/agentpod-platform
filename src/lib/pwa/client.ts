"use client";

/** Helpers for Baba as an installed app (Home Screen / desktop app) in the browser. */

/** iPhone or iPad (iPadOS reports itself as a Mac with a touch screen). */
export function isIos() {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
}

/** Opened from the Home Screen / as an installed app (not in a browser tab). */
export function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** "iPhone · Safari", "Android · Chrome", "Windows · Edge"… so people can tell their devices apart. */
export function deviceName() {
  const ua = navigator.userAgent;
  const os = isIos()
    ? /iPad/.test(ua) || ua.includes("Macintosh")
      ? "iPad"
      : "iPhone"
    : /Android/.test(ua)
      ? "Android"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X/.test(ua)
          ? "Mac"
          : /Linux/.test(ua)
            ? "Linux"
            : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Browser";
  return `${os} · ${browser}${isStandalone() ? " (app)" : ""}`;
}

/** The push service's public key, in the form the browser needs. */
export function urlBase64ToBytes(base64: string) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Baba's service worker (notifications, offline page). Null where the browser has none. */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    return await navigator.serviceWorker.ready;
  } catch {
    return null;
  }
}

/**
 * When someone signs out on this device: stop Baba's notifications here (so the next person using
 * this phone or computer doesn't get them), remove anything shared into Baba that wasn't sent yet,
 * and clear the number on the app icon. Never holds up signing out for more than `timeoutMs`.
 */
export function forgetDeviceOnSignOut(timeoutMs = 2000): Promise<void> {
  const work = (async () => {
    const tasks: Promise<unknown>[] = [];
    if ("caches" in window) tasks.push(caches.delete("baba-share").catch(() => false));
    const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
    if (nav.clearAppBadge) tasks.push(nav.clearAppBadge().catch(() => undefined));
    if ("serviceWorker" in navigator) {
      tasks.push(
        (async () => {
          const registration = await navigator.serviceWorker.getRegistration("/");
          const subscription = await registration?.pushManager?.getSubscription();
          if (!subscription) return;
          // Remove it on Baba's server first (needs the session that's about to end), then in the browser
          await fetch("/api/push", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ endpoint: subscription.endpoint }),
          }).catch(() => undefined);
          await subscription.unsubscribe().catch(() => false);
        })().catch(() => undefined),
      );
    }
    await Promise.all(tasks);
  })();
  return Promise.race([work, new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
}
