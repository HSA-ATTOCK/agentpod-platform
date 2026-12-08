import "server-only";
import { errorReportEmail } from "@/lib/email/templates";
import { isEmailConfigured, sendEmail } from "@/lib/email/mailer";
import { serverOrigin } from "@/lib/origin";
import { insightsDb } from "@/lib/insights/db";
import { isAdminConfigured } from "@/lib/supabase/admin";
import { createThrottle, errorFingerprint, redactText, redactUrl, trimStack, type ErrorReport } from "./error-details";
import { parseSentryDsn, sentryEnvelope } from "./sentry";

/**
 * Emails the platform owner about errors anywhere in Baba: server pages and API routes, the browser,
 * errors the app catches and logs, and Baba tasks that fail.
 *
 * Who gets it: ERROR_ALERT_EMAIL (one address, or several separated by commas), else GMAIL_USER.
 * When: in production (the live app). In development only with ERROR_ALERTS=on; ERROR_ALERTS=off turns it off.
 * Repeats of one error are grouped (one email per error every 30 minutes, at most 30 emails an hour).
 * Every error (repeats included) is also counted in Admin → Errors, and sent to Sentry when
 * SENTRY_DSN is set (each kind at most once a minute, at most 100 an hour).
 * Never throws: reporting an error must not cause another one.
 */

const store = globalThis as unknown as { __babaErrorThrottle?: ReturnType<typeof createThrottle>; __babaSentryThrottle?: ReturnType<typeof createThrottle> };
const throttle = (store.__babaErrorThrottle ??= createThrottle());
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

function recipients() {
  return (process.env.ERROR_ALERT_EMAIL || process.env.GMAIL_USER || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
}

/** Whether error emails will go out, and to whom (shown to platform admins on System health). */
export function errorAlertsStatus() {
  return { on: errorAlertsOn(), emailConfigured: isEmailConfigured(), recipients: recipients(), fromSetting: Boolean(process.env.ERROR_ALERT_EMAIL) };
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

function rowsFor(report: ErrorReport, repeats: number, dropped: number) {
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
  if (repeats > 0) add("Repeats", `Happened ${repeats} more time${repeats === 1 ? "" : "s"} since the last email about it (repeats are grouped).`);
  if (dropped > 0) add("Not emailed", `${dropped} other error${dropped === 1 ? " was" : "s were"} not emailed because of the limit of 30 emails an hour. See the server logs (CloudWatch).`);
  return rows;
}

/** Logs the error and, if it's new (not a repeat in the last 30 minutes), emails it. */
export async function reportError(report: ErrorReport): Promise<void> {
  try {
    const message = redactText(report.message || "Unknown error").slice(0, 2000);
    const fingerprint = errorFingerprint({ ...report, message });
    if (!errorAlertsOn()) return;
    await Promise.all([recordError(report, message, fingerprint), sendToSentry(report, message, fingerprint)]);
    if (!isEmailConfigured()) return;
    const to = recipients();
    if (!to.length) return;
    const allowed = throttle.take(fingerprint);
    if (!allowed) return;

    const where = report.route ?? (report.url ? redactUrl(report.url) : undefined);
    // A task's errors say what failed ("Baba task · A tool failed: web_fetch")
    const label = report.source === "baba-task" && report.name ? `${SOURCE_LABEL[report.source]} · ${report.name}` : SOURCE_LABEL[report.source];
    const subject = `[Baba error] ${label}${report.source === "baba-task" ? "" : where ? ` on ${where}` : ""}: ${message.slice(0, 90)}`;
    const summary =
      report.source === "browser"
        ? "A page in Baba had an error in someone's browser. These details were sent by that browser."
        : report.source === "baba-task" && report.name === "Task failed"
          ? "A Baba task ended with an error. The person who asked was also told by email (if their notifications are on)."
          : report.source === "baba-task"
            ? "Something went wrong inside a Baba task (a tool, a website it tried to open, a specialist, or Claude itself). The task may have carried on, so the person who asked may not have noticed. Open the chat to see what happened."
            : "Baba's server had an error while handling a request.";
    // A button to open the page (not for API calls other than GET: opening those shows nothing useful)
    const openable = report.method === undefined || report.method === "GET";
    const url = !openable
      ? undefined
      : report.url && /^https?:\/\//.test(report.url)
        ? redactUrl(report.url)
        : report.route?.startsWith("/") && !report.route.includes("[")
          ? `${serverOrigin()}${report.route}`
          : undefined;
    const email = errorReportEmail({
      to: to.join(", "),
      subject,
      heading: `${label}: ${message.slice(0, 140)}`,
      summary,
      rows: rowsFor({ ...report, message }, allowed.repeats, allowed.dropped),
      stack: report.stack ? redactText(trimStack(report.stack, 60) ?? "") : undefined,
      url,
    });
    await sendEmail(email);
  } catch {
    // Reporting must never break anything
  }
}

/** Adds the error to Admin → Errors (grouped by kind, with a count and the latest details). */
async function recordError(report: ErrorReport, message: string, fingerprint: string) {
  if (!isAdminConfigured()) return;
  try {
    const details: Record<string, string> = {};
    for (const row of rowsFor({ ...report, message }, 0, 0)) details[row.label] = row.value.slice(0, 1000);
    if (report.stack) details.Stack = redactText(trimStack(report.stack, 40) ?? "").slice(0, 8000);
    const location = report.route ?? (report.url ? redactUrl(report.url) : undefined);
    const { error } = await insightsDb().rpc("record_error", {
      p_fingerprint: fingerprint,
      p_source: report.source,
      p_message: message,
      p_location: location?.slice(0, 500) ?? null,
      p_details: details,
    });
    // Missing function (the Insights SQL hasn't been run yet): emails still work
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
