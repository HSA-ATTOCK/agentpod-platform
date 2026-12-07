"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { registerServiceWorker } from "@/lib/pwa/client";

/**
 * Baba as an app: starts the service worker (notifications, offline page), clears the dot on the
 * app icon when Baba is opened, and opens the right page when a notification is tapped while
 * Baba is already open (no reload).
 */
export function PwaClient() {
  const router = useRouter();

  useEffect(() => {
    // Development reloads files constantly; the service worker would only get in the way there
    if (process.env.NODE_ENV !== "production") return;
    void registerServiceWorker();
  }, []);

  useEffect(() => {
    function clearBadge() {
      if (document.visibilityState === "visible" && "clearAppBadge" in navigator) void navigator.clearAppBadge().catch(() => {});
    }
    clearBadge();
    document.addEventListener("visibilitychange", clearBadge);
    return () => document.removeEventListener("visibilitychange", clearBadge);
  }, []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    function onMessage(event: MessageEvent) {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type !== "baba-open" || !data.url) return;
      const url = new URL(data.url, window.location.origin);
      if (url.origin !== window.location.origin) return;
      router.push(`${url.pathname}${url.search}`);
      event.ports[0]?.postMessage("ok");
    }
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [router]);

  return null;
}
