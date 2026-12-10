import "server-only";
import { format } from "node:util";
import { describeError, errorAlertsOn, reportError } from "./report-error";

/**
 * Many server problems never reach Next.js's error handler: the app catches them, logs them
 * with console.error ("[baba/track] …", "[sites] …") and carries on with a friendly message, or
 * logs a warning with console.warn when it works around a problem ("website import: browser
 * couldn't read …", "reconnecting to Claude"). This also records and emails those, with the logged
 * text and the stack trace.
 */

const store = globalThis as unknown as { __babaConsoleWatched?: boolean; __babaReported?: WeakSet<object> };
const reported = (store.__babaReported ??= new WeakSet<object>());

/** Marks an error as already reported (by onRequestError), so the same error logged by Next.js isn't emailed twice. */
export function markReported(error: unknown) {
  if (typeof error === "object" && error !== null) reported.add(error);
}

// Lines that aren't new problems: the email sender's own failures (reporting them would loop),
// the structured line onRequestError writes for an error it has already reported, and browser
// errors that development mode copies into the server log (the browser already sent those), and
// the error recorder's own warnings (reporting those would loop).
const SKIP = [/^\[email\]/, /^\{"level":"error"/, /^\[browser\]/, /^\[errors\]/];

// Messages that aren't problems with Baba: Next.js refusing a made-up "server action" ID. Bots
// that scan the internet for old Next.js weaknesses send these ("y", "x"…); Next.js refuses them
// before running anything. (A real but outdated ID, after a deploy, is still recorded.)
const IGNORE = [/The Server Reference ID did not match the expected format/];

/** True for a logged message that is noise from outside, not a problem to record. */
export function isIgnoredLog(text: string) {
  return IGNORE.some((re) => re.test(text));
}

export function watchLoggedErrors() {
  if (store.__babaConsoleWatched || !errorAlertsOn()) return;
  store.__babaConsoleWatched = true;
  console.error = watched(console.error.bind(console), "Logged by the app (caught and handled)");
  console.warn = watched(console.warn.bind(console), "Warning logged by the app (it worked around it and carried on)");
}

function watched(original: (...args: unknown[]) => void, kind: string) {
  return (...args: unknown[]) => {
    original(...args);
    try {
      const first = typeof args[0] === "string" ? args[0] : "";
      if (SKIP.some((re) => re.test(first))) return;
      const error = args.find((a): a is Error => a instanceof Error);
      // Wait a moment: Next.js may log an error before onRequestError marks it as reported
      setTimeout(() => {
        if (error && reported.has(error)) return;
        if (error) reported.add(error);
        const text = format(...args.map((a) => (a instanceof Error ? a.message : a)));
        if (isIgnoredLog(text)) return;
        const area = /^\[([^\]]{1,40})\]/.exec(first)?.[1];
        const details = error ? describeError(error) : { message: text };
        void reportError({
          source: "server",
          kind,
          ...details,
          message: text || details.message,
          route: area ? `[${area}]` : undefined,
        });
      }, 1500).unref?.();
    } catch {
      // Never let reporting break logging
    }
  };
}
