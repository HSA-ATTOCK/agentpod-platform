import type { NextRequest } from "next/server";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { makeDeploymentLive, redeployWebsite, vercelWebsite, WebsiteActionError } from "@/lib/integrations/vercel-website";
import { projectName } from "@/lib/integrations/vercel-api";

// Uploading a big app takes a while; the deploy is then followed in the background (after())
export const maxDuration = 300;

function cleanProject(raw: unknown) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const name = projectName(raw);
  return name === raw.trim() ? name : null;
}

/** GET /api/websites/vercel?project=<name>: a Vercel project on a website's page (members). */
export async function GET(request: NextRequest) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const project = cleanProject(request.nextUrl.searchParams.get("project"));
  if (!project) return Response.json({ error: "Which project?" }, { status: 400 });
  return Response.json(await vercelWebsite(ctx, project), { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/websites/vercel (owners and admins)
 * { action: "redeploy", project }                 the newest version of what it was deployed from
 * { action: "make_live", project, deploymentId }  an earlier (or newer) deployment serves the live addresses
 */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const body = (await request.json().catch(() => ({}))) as { action?: string; project?: unknown; deploymentId?: unknown };
  const project = cleanProject(body.project);
  if (!project) return Response.json({ error: "Which project?" }, { status: 400 });
  try {
    if (body.action === "redeploy") return Response.json({ ok: true, ...(await redeployWebsite(ctx, project)) });
    if (body.action === "make_live") {
      const id = typeof body.deploymentId === "string" && /^[\w-]{4,100}$/.test(body.deploymentId) ? body.deploymentId : null;
      if (!id) return Response.json({ error: "Which deployment?" }, { status: 400 });
      return Response.json({ ok: true, ...(await makeDeploymentLive(ctx, project, id)) });
    }
    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    if (error instanceof WebsiteActionError) return Response.json({ error: error.message }, { status: error.status });
    console.error("[websites/vercel]", error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500 });
  }
}
