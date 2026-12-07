"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Counts which app pages are opened, for Admin → Insights (Baba's own database only; no
 * third-party analytics, no cookies). Sends the page address without its query, which the server
 * turns into a pattern (/workflows/[id]). Nothing is sent when the browser asks sites not to track
 * (Global Privacy Control or Do Not Track).
 */

function trackingAllowed() {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return !(nav.globalPrivacyControl === true || nav.doNotTrack === "1");
}

function send(name: "page_view" | "app_installed" | "app_opened", page: string) {
  try {
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const mobile = window.matchMedia("(pointer: coarse)").matches;
    void fetch("/api/insights", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, page, props: { standalone, mobile } }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Counting must never get in the way
  }
}

export function UsageTracker() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname || !trackingAllowed()) return;
    send("page_view", pathname);
  }, [pathname]);

  useEffect(() => {
    if (!trackingAllowed()) return;
    const once = sessionStorageFlag("baba:opened");
    if (once) send("app_opened", window.location.pathname);
    function onInstalled() {
      send("app_installed", window.location.pathname);
    }
    window.addEventListener("appinstalled", onInstalled);
    return () => window.removeEventListener("appinstalled", onInstalled);
  }, []);

  return null;
}

/** True the first time in this browser session (so "opened the app" counts once per visit). */
function sessionStorageFlag(key: string) {
  try {
    if (window.sessionStorage.getItem(key)) return false;
    window.sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}
