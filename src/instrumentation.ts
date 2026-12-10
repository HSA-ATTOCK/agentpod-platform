/**
 * Runs once when the server starts:
 * - starts the workflow scheduler, which checks every minute for workflows that are due
 *   (see src/lib/workflows/runner.ts). Turn it off with BABA_SCHEDULER=off (e.g. when an
 *   external cron calls /api/cron/workflows);
 * - starts error emails for errors the app catches and logs (see src/lib/monitoring/server-errors.ts).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Don't run during `next build`
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const { watchLoggedErrors } = await import("./lib/monitoring/server-errors");
  watchLoggedErrors();

  if (process.env.BABA_SCHEDULER === "off") return;
  const { startScheduler } = await import("./lib/workflows/scheduler");
  startScheduler();
}

/**
 * Server errors (pages, API routes, server actions, the proxy): one structured log line each
 * (picked up by CloudWatch), an email with the details to ERROR_ALERT_EMAIL (see
 * src/lib/monitoring/report-error.ts), and, if ALERT_WEBHOOK_URL is set (e.g. a Slack or Teams
 * incoming webhook), a short message there.
 */
export async function onRequestError(
  err: unknown,
  request: { path: string; method: string; headers: { [key: string]: string | string[] } },
  context: { routerKind: string; routePath: string; routeType: string; renderSource?: string },
) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { describeError, reportError } = await import("./lib/monitoring/report-error");
  const { isIgnoredLog, markReported } = await import("./lib/monitoring/server-errors");
  const { whoFromCookies } = await import("./lib/monitoring/who");
  markReported(err);

  const details = describeError(err);
  // Bots sending made-up server action IDs: Next.js refused them, nothing to fix
  if (isIgnoredLog(details.message)) return;
  console.error(
    JSON.stringify({ level: "error", at: new Date().toISOString(), route: context.routePath, type: context.routeType, method: request.method, message: details.message.slice(0, 500), digest: details.digest }),
  );

  const header = (name: string) => {
    const value = request.headers[name];
    return Array.isArray(value) ? value.join(", ") : value;
  };
  const host = header("x-forwarded-host") ?? header("host");
  const proto = header("x-forwarded-proto")?.split(",")[0] ?? "https";
  const kinds: Record<string, string> = { render: "Page", route: "API route", action: "Server action", proxy: "Proxy (runs before every page)" };

  const who = await whoFromCookies(header("cookie"));
  const forwarded = header("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean);
  await Promise.all([
    reportError({
      source: "server",
      ...details,
      kind: kinds[context.routeType] ?? context.routeType,
      route: context.routePath,
      method: request.method,
      url: host ? `${proto}://${host.split(",")[0].trim()}${request.path}` : request.path,
      referrer: header("referer"),
      userAgent: header("user-agent"),
      ip: header("x-real-ip") ?? forwarded?.at(-1),
      ...who,
      extra: context.renderSource ? { "Render step": context.renderSource } : undefined,
    }),
    sendWebhook(`Baba server error on ${request.method} ${context.routePath}: ${details.message.slice(0, 300)}${details.digest ? ` (digest ${details.digest})` : ""}`),
  ]);
}

async function sendWebhook(text: string) {
  const webhook = process.env.ALERT_WEBHOOK_URL;
  if (!webhook) return;
  try {
    await fetch(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(3000) });
  } catch {
    // Alerting must never break a request
  }
}
