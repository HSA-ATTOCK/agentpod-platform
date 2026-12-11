import type { NextRequest } from "next/server";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { workerName } from "@/lib/integrations/cloudflare-api";
import { cloudflareWebsite, makeCloudflareVersionLive, redeployCloudflare, WebsiteActionError } from "@/lib/integrations/cloudflare-website";

// Uploading a website to Cloudflare usually takes seconds; a large one can take longer
export const maxDuration = 300;

function cleanWorker(raw: unknown) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const name = workerName(raw);
    return name === raw.trim() ? name : null;
  } catch {
    return null;
  }
}

/** GET /api/websites/cloudflare?worker=<name>: a website on Cloudflare, for its page (members). */
export async function GET(request: NextRequest) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const worker = cleanWorker(request.nextUrl.searchParams.get("worker"));
  if (!worker) return Response.json({ error: "Which site?" }, { status: 400 });
  return Response.json(await cloudflareWebsite(ctx, worker), { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/websites/cloudflare (owners and admins)
 * { action: "redeploy", worker }            the website's newest version
 * { action: "make_live", worker, version }  an earlier (or newer) saved version
 */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const body = (await request.json().catch(() => ({}))) as { action?: string; worker?: unknown; version?: unknown };
  const worker = cleanWorker(body.worker);
  if (!worker) return Response.json({ error: "Which site?" }, { status: 400 });
  try {
    if (body.action === "redeploy") return Response.json({ ok: true, ...(await redeployCloudflare(ctx, worker)) });
    if (body.action === "make_live") {
      const version = typeof body.version === "number" && Number.isInteger(body.version) && body.version > 0 ? body.version : null;
      if (!version) return Response.json({ error: "Which version?" }, { status: 400 });
      return Response.json({ ok: true, ...(await makeCloudflareVersionLive(ctx, worker, version)) });
    }
    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    if (error instanceof WebsiteActionError) return Response.json({ error: error.message }, { status: error.status });
    console.error("[websites/cloudflare]", error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500 });
  }
}
