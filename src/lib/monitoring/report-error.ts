import "server-only";
import { serverOrigin } from "@/lib/origin";
import { insightsDb } from "@/lib/insights/db";
import { isAdminConfigured } from "@/lib/supabase/admin";
import { createThrottle, errorFingerprint, redactText, redactUrl, trimStack, type ErrorReport } from "./error-details";
import { parseSentryDsn, sentryEnvelope } from "./sentry";

/**
 * Records errors from anywhere in Baba (server pages and API routes, the browser, errors the app
 * catches and logs, Baba tasks that fail) in Admin → Errors, grouped by kind with a count and the
 * latest details. They are NOT emailed (too many emails): check Admin → Errors instead.
 *
 * When: in production (the live app). In development only with ERROR_ALERTS=on; ERROR_ALERTS=off turns it off.
 * Also sent to Sentry when SENTRY_DSN is set (each kind at most once a minute, at most 100 an hour).
 * Never throws: reporting an error must not cause another one.
 */

const store = globalThis as unknown as { __babaSentryThrottle?: ReturnType<typeof createThrottle> };
const sentryThrottle = (store.__babaSentryThrottle ??= createThrottle({ windowMs: 60_000, maxPerHour: 100 }));

const SOURCE_LABEL: Record<ErrorReport["source"], string> = {
  server: "Server error",
  browser: "Browser error",
  "baba-task": "Baba task",
};

export function errorAlertsOn() {
  const setting = process.env.ERROR_ALERTS?.toLowerCase();
  if (setting === "off") return false;
  return process.env.NODE_ENV === "production" || setting === "on";
}

/** Whether errors are being recorded here, and whether Sentry gets them too (shown on System health). */
export function errorAlertsStatus() {
  return { on: errorAlertsOn(), sentry: Boolean(parseSentryDsn(process.env.SENTRY_DSN)) };
}

/** Plain-text error details from anything that was thrown. */
export function describeError(error: unknown): Pick<ErrorReport, "message" | "name" | "stack" | "digest"> {
  if (error instanceof Error) {
    const digest = "digest" in error ? String((error as { digest: unknown }).digest) : undefined;
    const cause = error.cause instanceof Error ? `\nCaused by: ${error.cause.stack ?? error.cause.message}` : "";
    return { message: error.message || error.name, name: error.name, stack: (error.stack ?? "") + cause || undefined, digest };
  }
  if (typeof error === "object" && error !== null) {
    const o = error as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
    // Supabase errors are plain objects: { message, code, details, hint }
    if (typeof o.message === "string") {
      const more = [o.code && `code ${o.code}`, o.details && `details: ${o.details}`, o.hint && `hint: ${o.hint}`].filter(Boolean).join("; ");
      return { message: more ? `${o.message} (${more})` : o.message };
    }
    try {
      return { message: JSON.stringify(error).slice(0, 2000) };
    } catch {
      return { message: String(error) };
    }
  }
  return { message: String(error) };
}

function rowsFor(report: ErrorReport) {
  const rows: { label: string; value: string }[] = [];
  const add = (label: string, value: string | number | boolean | null | undefined) => {
    if (value !== undefined && value !== null && value !== "") rows.push({ label, value: redactText(String(value)).slice(0, 2000) });
  };
  add("What happened", report.message);
  add("Error type", report.name);
  add("Where", SOURCE_LABEL[report.source] + (report.kind ? ` · ${report.kind}` : ""));
  add("Page or API", [report.method, report.route].filter(Boolean).join(" "));
  add("Full address", redactUrl(report.url));
  add("Came from", redactUrl(report.referrer));
  add("User", report.user ? [report.user.name, report.user.email, report.user.id && `(id ${report.user.id})`].filter(Boolean).join(" ") : "Not signed in, or unknown");
  add("Workspace", report.workspace ? [report.workspace.name, report.workspace.id && `(id ${report.workspace.id})`].filter(Boolean).join(" ") : undefined);
  add("Browser / device", report.userAgent);
  add("IP address", report.ip);
  for (const [key, value] of Object.entries(report.extra ?? {})) add(key, value);
  add("Error reference", report.digest);
  add("When (UTC)", new Date().toISOString().replace("T", " ").slice(0, 19));
  add("App", `${serverOrigin()} · version ${process.env.BABA_VERSION ?? "dev"} · ${process.env.NODE_ENV}`);
  return rows;
}

/** Records the error in Admin → Errors (and Sentry when set up). Never emailed. */
export async function reportError(report: ErrorReport): Promise<void> {
  try {
    const message = redactText(report.message || "Unknown error").slice(0, 2000);
    const fingerprint = errorFingerprint({ ...report, message });
    if (!errorAlertsOn()) return;
    await Promise.all([recordError(report, message, fingerprint), sendToSentry(report, message, fingerprint)]);
  } catch {
    // Reporting must never break anything
  }
}

/** Adds the error to Admin → Errors (grouped by kind, with a count and the latest details). */
async function recordError(report: ErrorReport, message: string, fingerprint: string) {
  if (!isAdminConfigured()) return;
  try {
    const details: Record<string, string> = {};
    for (const row of rowsFor({ ...report, message })) details[row.label] = row.value.slice(0, 1000);
    if (report.stack) details.Stack = redactText(trimStack(report.stack, 40) ?? "").slice(0, 8000);
    const location = report.route ?? (report.url ? redactUrl(report.url) : undefined);
    const { error } = await insightsDb().rpc("record_error", {
      p_fingerprint: fingerprint,
      p_source: report.source,
      p_message: message,
      p_location: location?.slice(0, 500) ?? null,
      p_details: details,
    });
    // Missing function (the Insights SQL hasn't been run yet): nothing to record into
    if (error && error.code !== "PGRST202" && error.code !== "42883") console.warn("[errors]", error.message);
  } catch {
    // Reporting must never break anything
  }
}

/** Also sends it to Sentry when SENTRY_DSN is set. */
async function sendToSentry(report: ErrorReport, message: string, fingerprint: string) {
  const target = parseSentryDsn(process.env.SENTRY_DSN);
  if (!target || !sentryThrottle.take(fingerprint)) return;
  try {
    const body = sentryEnvelope(target, {
      eventId: crypto.randomUUID().replace(/-/g, ""),
      fingerprint,
      source: report.source,
      message,
      name: report.name,
      stack: report.stack ? redactText(trimStack(report.stack, 60) ?? "") : undefined,
      route: report.route,
      method: report.method,
      url: redactUrl(report.url),
      userId: report.user?.id,
      release: process.env.BABA_VERSION,
      environment: process.env.NODE_ENV,
      details: { kind: report.kind ?? "", digest: report.digest ?? "", workspace: report.workspace?.id ?? "" },
    });
    await fetch(target.url, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": target.auth },
      body,
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Sentry being down mustn't cause more errors
  }
}

/** Runs reportError without waiting (for places that shouldn't be slowed down). */
export function reportErrorLater(report: ErrorReport) {
  void reportError(report);
}
