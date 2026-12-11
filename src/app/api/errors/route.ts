import { bodyTooLarge, clientIp, rateLimited, readBodyText } from "@/lib/rate-limit";
import { isBrowserNoise } from "@/lib/monitoring/error-details";
import { reportError } from "@/lib/monitoring/report-error";
import { whoFromCookies } from "@/lib/monitoring/who";

const MAX_BODY = 32_000;
const str = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.slice(0, max) : undefined);

/**
 * POST /api/errors — errors from Baba's pages in the browser (sent by src/instrumentation-client.ts).
 * Body: { message, name?, stack?, kind?, url?, referrer?, digest?, extra? }
 * Emailed to the platform owner with who was signed in. Only accepted from Baba's own pages,
 * at most 20 a minute per IP address; always answers 204 so a page never retries or shows anything.
 */
export async function POST(request: Request) {
  const done = new Response(null, { status: 204 });
  // Browsers say where a request came from; only take reports from Baba's own pages
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return done;
  if (bodyTooLarge(request, MAX_BODY)) return done;
  if (rateLimited(`errors:${clientIp(request)}`, 20, 60_000)) return done;

  let body: Record<string, unknown>;
  try {
    // Capped while reading too: a chunked upload has no Content-Length for the check above
    const text = await readBodyText(request, MAX_BODY);
    if (text === null) return done;
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return done;
  }
  const message = str(body.message, 2000);
  if (!message) return done;
  const stack = str(body.stack, 12_000);
  if (isBrowserNoise(message, stack)) return done;

  const url = str(body.url, 2000);
  let route: string | undefined;
  try {
    route = url ? new URL(url).pathname : undefined;
  } catch {
    route = undefined;
  }
  const extra: Record<string, string> = {};
  if (body.extra && typeof body.extra === "object") {
    for (const [key, value] of Object.entries(body.extra as Record<string, unknown>).slice(0, 12)) {
      const v = str(typeof value === "number" || typeof value === "boolean" ? String(value) : value, 500);
      if (v) extra[key.slice(0, 40)] = v;
    }
  }

  await reportError({
    source: "browser",
    message,
    name: str(body.name, 100),
    stack,
    digest: str(body.digest, 100),
    kind: str(body.kind, 80),
    route,
    url,
    referrer: str(body.referrer, 2000),
    userAgent: request.headers.get("user-agent") ?? undefined,
    ip: clientIp(request),
    ...(await whoFromCookies(request.headers.get("cookie"))),
    extra,
  });
  return done;
}
