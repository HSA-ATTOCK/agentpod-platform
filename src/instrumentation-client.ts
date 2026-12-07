/**
 * Runs in the browser before Baba's pages become interactive: sends errors that happen in the
 * browser to /api/errors, which emails them to the platform owner (see src/lib/monitoring).
 * Covers crashes, failed promises and errors the pages log. Errors that show the
 * "Something went wrong" screen are sent by that screen (src/components/ui/error-screen.tsx).
 */
import { sendBrowserError } from "@/lib/monitoring/send-browser-error";

if (process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_ERROR_ALERTS === "on") {
  try {
    window.addEventListener("error", (event) => {
      // A file (script, image) that failed to load has no error object
      if (!event.error && !event.message) return;
      sendBrowserError(event.error ?? event.message, "Uncaught error", event.filename ? { File: `${event.filename}:${event.lineno}:${event.colno}` } : undefined);
    });
    window.addEventListener("unhandledrejection", (event) => {
      sendBrowserError(event.reason, "Unhandled promise (a failed request or async step nobody caught)");
    });
    // Errors the pages catch and log (e.g. "couldn't save the chat")
    const original = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      original(...args);
      const error = args.find((a) => a instanceof Error);
      const text = args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : "")).filter(Boolean).join(" ");
      if (error || text) sendBrowserError(error ?? text, "Logged by the page (caught and handled)", error && text !== (error as Error).message ? { "Logged text": text.slice(0, 500) } : undefined);
    };
  } catch {
    // Monitoring must never stop the app from loading
  }
}
