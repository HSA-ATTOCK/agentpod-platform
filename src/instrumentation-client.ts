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
    // Failed answers from the servers that a page caught and showed as a message (e.g. Supabase's
    // "Error sending confirmation email" on sign-up), which never become a crash or a log line.
    // Reported: Supabase answering 5xx, or 429 for sign-in and email limits, or refusing a database
    // read or write (400 or 403, e.g. "permission denied for table …"); Baba's own API answering 5xx
    // with a handled message (a 5xx without one was thrown on the server, which has emailed it already).
    // Never the request body (it can hold passwords).
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await originalFetch(input, init);
      try {
        const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const url = new URL(raw, window.location.href);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        const fromSupabase = Boolean(supabaseUrl && url.href.startsWith(supabaseUrl));
        const ownApi = url.origin === window.location.origin && url.pathname.startsWith("/api/") && url.pathname !== "/api/errors" && url.pathname !== "/api/admin/test-error";
        const status = response.status;
        const worthReporting =
          (fromSupabase && (status >= 500 || (status === 429 && url.pathname.startsWith("/auth/")))) ||
          (fromSupabase && url.pathname.startsWith("/rest/") && (status === 400 || status === 403)) ||
          (ownApi && status >= 500 && (response.headers.get("content-type") ?? "").includes("json"));
        if (worthReporting) {
          void response
            .clone()
            .text()
            .then((body) => {
              let detail = body.slice(0, 500);
              try {
                const json = JSON.parse(body) as { msg?: string; message?: string; error?: string; error_description?: string; code?: string | number; error_code?: string };
                detail = [json.msg ?? json.message ?? json.error_description ?? json.error, json.error_code ?? json.code].filter(Boolean).join(" · ") || detail;
              } catch {
                // not JSON: keep the text
              }
              const service = fromSupabase
                ? url.pathname.startsWith("/auth/")
                  ? "Supabase sign-in service"
                  : url.pathname.startsWith("/rest/")
                    ? `Supabase database (${url.pathname.split("/").pop()})`
                    : "Supabase"
                : "Baba API";
              sendBrowserError(`${service} failed: ${status} ${detail || response.statusText}`.trim(), "A request failed and the page showed a message", {
                Request: `${method} ${url.pathname}`,
                "HTTP status": status,
                Service: service,
              });
            })
            .catch(() => {});
        }
      } catch {
        // never affect the request
      }
      return response;
    };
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
