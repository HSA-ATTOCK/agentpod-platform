import { isBrowserNoise } from "./error-details";

/**
 * Sends an error from the browser to /api/errors (which emails it to the platform owner).
 * At most 10 reports per page load, and each different error only once.
 */

const sent = new Set<string>();

export function sendBrowserError(error: unknown, kind: string, extra?: Record<string, string | number | boolean | undefined>) {
  try {
    if (typeof window === "undefined") return;
    const err = error instanceof Error ? error : null;
    const message =
      err?.message ||
      (typeof error === "string" ? error : (() => {
        try {
          return JSON.stringify(error);
        } catch {
          return String(error);
        }
      })());
    if (!message || isBrowserNoise(message, err?.stack)) return;
    // An error with a digest happened on the server, which has already emailed it with more detail
    const digest = err && "digest" in err && (err as { digest: unknown }).digest ? String((err as { digest: unknown }).digest) : undefined;
    if (digest) return;
    if (sent.has(message) || sent.size >= 10) return;
    sent.add(message);
    void fetch("/api/errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        message: message.slice(0, 2000),
        name: err?.name,
        stack: err?.stack?.slice(0, 12_000),
        kind,
        url: window.location.href,
        referrer: document.referrer || undefined,
        extra: {
          "Screen size": `${window.innerWidth}×${window.innerHeight}`,
          Language: navigator.language,
          Online: navigator.onLine,
          ...extra,
        },
      }).slice(0, 30_000),
    }).catch(() => {});
  } catch {
    // Never let reporting cause another error
  }
}
