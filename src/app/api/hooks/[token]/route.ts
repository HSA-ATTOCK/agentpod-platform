import { createHash } from "node:crypto";
import { after } from "next/server";
import { maintenanceOn } from "@/lib/platform/maintenance";
import { bodyTooLarge, rateLimitedShared } from "@/lib/rate-limit";
import { runWorkflowFromWebhook } from "@/lib/workflows/runner";

/**
 * POST /api/hooks/<token> — starts the workflow this secret link belongs to.
 * The request body (JSON, form or text, up to 20 KB) is handed to Baba as data.
 * Answers 202 straight away; the run continues in the background and appears in Activity.
 */
const MAX_BODY = 20_000;
const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_WINDOW = 30;
const TOKEN = /^[A-Za-z0-9_-]{32}$/;

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Links are 24 random bytes in base64url (32 characters): anything else can't be one
  if (!TOKEN.test(token)) return Response.json({ error: "Unknown or disabled webhook." }, { status: 404 });
  // Maintenance mode: nothing starts. Most senders try again later on a 503.
  if (await maintenanceOn()) {
    return Response.json({ error: "Baba is down for maintenance. Please try again later." }, { status: 503, headers: { "Retry-After": "600", "Cache-Control": "no-store" } });
  }
  // Per-link rate limit, shared by every server (counted atomically, so parallel requests can't all
  // slip through). Counted under a fingerprint of the link, so the secret link itself isn't stored.
  const key = createHash("sha256").update(token).digest("base64url").slice(0, 32);
  if (await rateLimitedShared(`hook:${key}`, MAX_PER_WINDOW, WINDOW_MS)) {
    return Response.json({ error: "Too many runs from this webhook. Try again later." }, { status: 429 });
  }
  if (bodyTooLarge(request, MAX_BODY)) return Response.json({ error: "Body too large (max 20 KB)." }, { status: 413 });

  const raw = await request.text().catch(() => "");
  if (raw.length > MAX_BODY) return Response.json({ error: "Body too large (max 20 KB)." }, { status: 413 });
  let payload = raw;
  try {
    payload = JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    // not JSON: pass the text as it is
  }

  const started = await runWorkflowFromWebhook(token, payload || "(empty body)");
  if (!started) return Response.json({ error: "Unknown or disabled webhook." }, { status: 404 });
  after(() => started.run);
  return Response.json({ ok: true, status: "started" }, { status: 202 });
}
