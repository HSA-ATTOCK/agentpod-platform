import "server-only";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";

/**
 * Rate limits.
 * - rateLimitedShared: counted in the database, so the limit holds across every Baba server.
 *   Use it for anything that matters (sign-ups, forms, invites, exports, Baba requests).
 * - rateLimited: a sliding window kept in this server's memory (per instance), for hot paths
 *   and as the fallback when the database can't be reached.
 */
const store = globalThis as unknown as { __babaRateLimits?: Map<string, number[]> };
const hits = (store.__babaRateLimits ??= new Map());

/** Most keys kept in memory: made-up keys (random tokens, many IPs) can't grow it without end. */
const MAX_KEYS = 10_000;

function prune(now: number, windowMs: number) {
  for (const [k, v] of hits) if (!v.some((t: number) => now - t < windowMs)) hits.delete(k);
  // Still too many (a flood of fresh keys): forget the oldest ones (a Map keeps insertion order)
  for (const k of hits.keys()) {
    if (hits.size <= MAX_KEYS * 0.9) break;
    hits.delete(k);
  }
}

/** Returns the seconds to wait if `key` made more than `max` calls in `windowMs`, otherwise null (and counts the call). */
export function rateLimited(key: string, max: number, windowMs: number): number | null {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t: number) => now - t < windowMs);
  if (recent.length >= max) return Math.ceil((recent[0] + windowMs - now) / 1000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > MAX_KEYS) prune(now, windowMs);
  return null;
}

/** What rateLimitedShared needs from the database (the admin client; a stand-in in tests). */
export type RateLimitDb = {
  rpc: (fn: "rate_limit_hit", args: { p_key: string; p_max: number; p_window_seconds: number }) => PromiseLike<{ data: number | null; error: { message: string } | null }>;
};

/** How long to wait for the database before counting in memory instead. */
const SHARED_TIMEOUT_MS = 1_500;
let warned = 0;

/**
 * Like rateLimited, but counted in the database so every server shares the count.
 * If the database is slow or down it falls back to this server's memory: people are never
 * blocked because the limiter itself has a problem.
 */
export async function rateLimitedShared(key: string, max: number, windowMs: number, db?: RateLimitDb): Promise<number | null> {
  const client = db ?? (isAdminConfigured() ? (getSupabaseAdmin() as unknown as RateLimitDb) : null);
  if (!client) return rateLimited(key, max, windowMs);
  const seconds = Math.min(Math.max(Math.ceil(windowMs / 1000), 1), 604_800);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), SHARED_TIMEOUT_MS);
    });
    const { data, error } = await Promise.race([client.rpc("rate_limit_hit", { p_key: key.slice(0, 300), p_max: max, p_window_seconds: seconds }), timeout]);
    if (error || typeof data !== "number") throw new Error(error?.message ?? "no answer");
    return data > 0 ? data : null;
  } catch (error) {
    // At most one warning a minute (the migration may not have been run yet)
    if (Date.now() - warned > 60_000) {
      warned = Date.now();
      console.warn("[rate-limit] shared limit unavailable, counting on this server only:", error instanceof Error ? error.message : error);
    }
    return rateLimited(key, max, windowMs);
  } finally {
    clearTimeout(timer);
  }
}

export function tooManyRequests(waitSeconds: number) {
  return Response.json(
    { error: `You're sending requests too quickly. Please wait ${waitSeconds} seconds.` },
    { status: 429, headers: { "Retry-After": String(waitSeconds) } },
  );
}

/**
 * The visitor's IP. Each proxy in front of the app adds the address it saw to the END of
 * X-Forwarded-For; anything earlier can be made up by the visitor. With TRUSTED_PROXY_HOPS
 * proxies (1 = just a load balancer, 2 = CloudFront then the load balancer) the visitor is that
 * many entries from the end. x-real-ip is only used where the host sets it (TRUST_X_REAL_IP=1):
 * otherwise anyone could send it and dodge the limits.
 */
export function clientIp(request: Request) {
  if (process.env.TRUST_X_REAL_IP === "1") {
    const real = request.headers.get("x-real-ip")?.trim();
    if (real) return real;
  }
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  const hops = Math.min(Math.max(Math.trunc(Number(process.env.TRUSTED_PROXY_HOPS)) || 1, 1), 5);
  // Fewer entries than proxies (e.g. the load balancer reached directly): the first one is the visitor
  return forwarded.at(-hops) ?? forwarded[0] ?? "unknown";
}

/**
 * Rejects bodies over `max` bytes before reading them, when the client says how big they are. Only a first
 * check (a chunked upload sends no Content-Length): read the body with readBodyText or readBodyForm.
 */
export function bodyTooLarge(request: Request, max: number) {
  const length = Number(request.headers.get("content-length") ?? "0");
  return Number.isFinite(length) && length > max;
}

/**
 * The request's body, at most `max` bytes; null when it's larger. Refused straight away when Content-Length
 * says so, otherwise as soon as the bytes read pass `max`, and the rest is never taken from the sender.
 * A body that breaks off part-way throws, as request.text() does.
 */
async function readBodyBytes(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (bodyTooLarge(request, max)) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      // Stop the upload; nothing needs to wait for that
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

/** The body as text, at most `max` bytes (null when it's larger). Decoded exactly as request.text() does. */
export async function readBodyText(request: Request, max: number): Promise<string | null> {
  const body = await readBodyBytes(request, max);
  return body === null ? null : new TextDecoder().decode(body);
}

/**
 * The body as a urlencoded or multipart form, at most `max` bytes (null when it's larger). The bytes are
 * parsed with the request's own Content-Type, which carries the multipart boundary; anything that isn't a
 * form throws, as request.formData() does.
 */
export async function readBodyForm(request: Request, max: number): Promise<FormData | null> {
  const body = await readBodyBytes(request, max);
  if (body === null) return null;
  const type = request.headers.get("content-type");
  return new Request(request.url, { method: "POST", headers: type ? { "content-type": type } : {}, body }).formData();
}
