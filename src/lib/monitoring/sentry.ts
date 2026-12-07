/**
 * Optional: errors also go to Sentry when SENTRY_DSN is set (Sentry → Project settings → Client
 * keys). Sent straight to Sentry's "envelope" address; no Sentry library needed. Pure helpers here
 * (the unit tests use them); report-error.ts does the sending.
 */

export type SentryTarget = { url: string; auth: string; dsn: string };

/** https://<key>@<host>/<project> → where to send, and the auth header. Null if it isn't a DSN. */
export function parseSentryDsn(dsn: string | undefined): SentryTarget | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn.trim());
    const project = url.pathname.split("/").filter(Boolean).pop();
    if (url.protocol !== "https:" || !url.username || !project || !/^\d+$/.test(project)) return null;
    const prefix = url.pathname.slice(0, url.pathname.lastIndexOf(`/${project}`));
    return {
      url: `${url.protocol}//${url.host}${prefix}/api/${project}/envelope/`,
      auth: `Sentry sentry_version=7, sentry_key=${url.username}, sentry_client=baba/1.0`,
      dsn: dsn.trim(),
    };
  } catch {
    return null;
  }
}

export type SentryErrorInput = {
  eventId: string;
  fingerprint: string;
  source: string;
  message: string;
  name?: string;
  stack?: string;
  route?: string;
  method?: string;
  url?: string;
  userId?: string;
  release?: string;
  environment?: string;
  details?: Record<string, string>;
};

/** One error as a Sentry envelope (three JSON lines). No emails or IP addresses are included. */
export function sentryEnvelope(target: SentryTarget, e: SentryErrorInput, now = new Date()): string {
  const event = {
    event_id: e.eventId,
    timestamp: now.getTime() / 1000,
    platform: e.source === "browser" ? "javascript" : "node",
    level: "error",
    logger: e.source,
    release: e.release,
    environment: e.environment,
    message: { formatted: e.message },
    exception: { values: [{ type: e.name || "Error", value: e.message }] },
    fingerprint: [e.fingerprint],
    tags: { source: e.source, ...(e.route ? { route: e.route } : {}) },
    request: e.url || e.method ? { url: e.url, method: e.method } : undefined,
    user: e.userId ? { id: e.userId } : undefined,
    extra: { ...(e.details ?? {}), ...(e.stack ? { stack: e.stack } : {}) },
  };
  const header = { event_id: e.eventId, dsn: target.dsn, sent_at: now.toISOString() };
  return `${JSON.stringify(header)}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}\n`;
}
