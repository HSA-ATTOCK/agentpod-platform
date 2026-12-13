/**
 * Pure helpers for error reports (no "server-only", so the unit tests can use them):
 * hiding secrets in addresses, grouping repeats of the same error, and the throttle for Sentry.
 */

export type ErrorSource = "server" | "browser" | "baba-task";

export type ErrorReport = {
  source: ErrorSource;
  message: string;
  name?: string;
  stack?: string;
  /** Next.js's id for a server error (also shown to the user as "Error reference"). */
  digest?: string;
  /** The app route, e.g. /api/sites or /ask. */
  route?: string;
  method?: string;
  /** The full page address (secrets in it are hidden). */
  url?: string;
  referrer?: string;
  /** e.g. "Route handler", "Server component", "Unhandled promise", "Logged by the app". */
  kind?: string;
  user?: { id?: string; email?: string; name?: string };
  workspace?: { id?: string; name?: string };
  userAgent?: string;
  ip?: string;
  /** Any other details, shown as a list in Admin → Errors. */
  extra?: Record<string, string | number | boolean | null | undefined>;
};

const SECRET_PARAM = /token|code|key|secret|password|pass|signature|sig|auth|session|state|otp|jwt|credential/i;

/** Hides the values of query parameters that may hold secrets (?code=…, ?token=…). */
export function redactUrl(raw: string | undefined) {
  if (!raw) return raw;
  try {
    const relative = raw.startsWith("/");
    const url = new URL(raw, "http://relative.invalid");
    for (const key of [...new Set(url.searchParams.keys())]) if (SECRET_PARAM.test(key)) url.searchParams.set(key, "[hidden]");
    // A #fragment can hold sign-in tokens (#access_token=…)
    const hash = url.hash ? "#[hidden]" : "";
    url.hash = "";
    return (relative ? `${url.pathname}${url.search}` : url.toString()) + hash;
  } catch {
    return raw.slice(0, 500);
  }
}

/** Hides things that look like secrets inside an error message or stack. */
export function redactText(text: string) {
  return text
    .replace(/\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}/g, "$1_$2_[hidden]")
    .replace(/\bsk-ant-[A-Za-z0-9_-]{8,}/g, "sk-ant-[hidden]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, "[hidden token]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[hidden]")
    .replace(/((?:password|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',}]{4,}/gi, "$1[hidden]");
}

/** Groups repeats of one error: ids, numbers and quoted values don't make it a different error. */
export function errorFingerprint(report: Pick<ErrorReport, "source" | "message" | "name" | "route">) {
  const message = report.message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/\d+/g, "<n>")
    .replace(/"[^"]{0,200}"|'[^']{0,200}'/g, "<v>")
    .slice(0, 300);
  const route = (report.route ?? "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<id>").split("?")[0];
  return `${report.source}|${report.name ?? ""}|${route}|${message}`;
}

/** True for browser noise that isn't a problem in Baba (extensions, cancelled requests, harmless browser warnings). */
export function isBrowserNoise(message: string, stack = "") {
  if (/^Script error\.?$/i.test(message.trim())) return true; // another site's script, no details available
  if (/ResizeObserver loop/i.test(message)) return true;
  if (/AbortError|The user aborted a request|signal is aborted/i.test(message)) return true;
  if (/(chrome|moz|safari(-web)?)-extension:\/\//i.test(stack + message)) return true;
  if (/^NEXT_(REDIRECT|NOT_FOUND|HTTP_ERROR_FALLBACK)/.test(message)) return true; // Next.js control flow, not errors
  return false;
}

/**
 * Decides which errors are sent on (to Sentry), so a broken page doesn't send hundreds:
 * the first of each kind goes out straight away; repeats within `windowMs` are only counted and
 * counted for the next one sent; and at most `maxPerHour` go out in total per hour.
 */
export function createThrottle({ windowMs = 30 * 60_000, maxPerHour = 30, now = () => Date.now() } = {}) {
  const lastSent = new Map<string, { at: number; skipped: number }>();
  let sentTimes: number[] = [];
  let droppedOverLimit = 0;

  return {
    /** null: don't send (counted). Otherwise how many repeats were held back since the last one sent, and how many others were dropped by the hourly limit. */
    take(fingerprint: string): { repeats: number; dropped: number } | null {
      const t = now();
      const seen = lastSent.get(fingerprint);
      if (seen && t - seen.at < windowMs) {
        seen.skipped++;
        return null;
      }
      sentTimes = sentTimes.filter((s) => t - s < 60 * 60_000);
      if (sentTimes.length >= maxPerHour) {
        droppedOverLimit++;
        if (seen) seen.skipped++;
        return null;
      }
      sentTimes.push(t);
      const result = { repeats: seen?.skipped ?? 0, dropped: droppedOverLimit };
      droppedOverLimit = 0;
      lastSent.set(fingerprint, { at: t, skipped: 0 });
      if (lastSent.size > 2000) for (const [k, v] of lastSent) if (t - v.at > windowMs) lastSent.delete(k);
      return result;
    },
  };
}

/** The first lines of a stack trace (enough to find the place in the code), without Next.js's and Node's own lines. */
export function trimStack(stack: string | undefined, lines = 40) {
  if (!stack) return undefined;
  const framework = /node_modules[\\/](next|react|react-dom|scheduler)[\\/]|\(node:internal|^\s+at node:internal|^\s+at (async )?AsyncLocalStorage\.run/;
  const kept = stack.split("\n").filter((line, i) => i === 0 || !framework.test(line));
  const hidden = stack.split("\n").length - kept.length;
  const all = hidden ? [...kept, `(${hidden} lines from Next.js and Node.js hidden)`] : kept;
  return all.length > lines ? [...all.slice(0, lines), `… ${all.length - lines} more lines`].join("\n") : all.join("\n");
}
