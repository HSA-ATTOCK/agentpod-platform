import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { isProductionConfigured } from "@/lib/sites/production";
import { cancelScheduledUpdate, listScheduledUpdates, ScheduleError, scheduleSiteUpdate } from "@/lib/sites/scheduled-updates";

const headers = { "Cache-Control": "no-store" };

/**
 * Scheduled changes for one website (the website page → Scheduled changes).
 * GET: the list. POST { version, target, runAt, note }: set one. DELETE { id }: cancel a waiting one.
 * Everyone in the workspace can read; only owners and admins can set or cancel.
 */
async function run(params: Promise<{ id: string }>, work: (ctx: NonNullable<Awaited<ReturnType<typeof getAppContext>>>, siteId: string) => Promise<unknown>) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const { id } = await params;
  try {
    await work(ctx, id);
    const updates = await listScheduledUpdates(ctx, id);
    return Response.json({ updates, canManage: ctx.workspace.role === "owner" || ctx.workspace.role === "admin", liveAvailable: isProductionConfigured() }, { headers });
  } catch (error) {
    if (error instanceof ScheduleError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[site schedule]", error instanceof Error ? error.message : error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500, headers });
  }
}

export function GET(_request: Request, { params }: RouteContext<"/api/sites/[id]/schedule">) {
  return run(params, async () => {});
}

export function POST(request: Request, { params }: RouteContext<"/api/sites/[id]/schedule">) {
  return run(params, async (ctx, siteId) => {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    await scheduleSiteUpdate(ctx, { siteId, version: body.version, target: body.target, runAt: body.runAt, note: body.note });
  });
}

export function DELETE(request: Request, { params }: RouteContext<"/api/sites/[id]/schedule">) {
  return run(params, async (ctx) => {
    const body = (await request.json().catch(() => ({}))) as { id?: unknown };
    await cancelScheduledUpdate(ctx, typeof body.id === "string" ? body.id : "");
  });
}
