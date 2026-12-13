import { guardStatus, resumeGuard, saveGuard } from "@/lib/baba/spend-guard";
import { getAppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { maintenanceBlock } from "@/lib/platform/maintenance";

/**
 * The workspace's spending guard (Settings → AI & spending).
 * GET: where it stands (any member). PATCH { hourlyUsd: null | 0 | dollars }: automatic, off, or a
 * fixed amount an hour. POST { action: "resume" }: carry on after a pause. Owners and admins only.
 */

async function member(id: string, manage: boolean) {
  const app = await getAppContext();
  if (!app) return { response: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(app);
  if (down) return { response: down };
  const membership = app.workspaces.find((w) => w.id === id);
  if (!membership) return { response: Response.json({ error: "Not found." }, { status: 404 }) };
  if (manage && membership.role !== "owner" && membership.role !== "admin") {
    return { response: Response.json({ error: "Only the workspace's owner or an admin can change this." }, { status: 403 }) };
  }
  return { app };
}

export async function GET(_request: Request, ctx: RouteContext<"/api/workspaces/[id]/spend-guard">) {
  const { id } = await ctx.params;
  const { app, response } = await member(id, false);
  if (!app) return response;
  return Response.json(await guardStatus(id));
}

export async function PATCH(request: Request, ctx: RouteContext<"/api/workspaces/[id]/spend-guard">) {
  const { id } = await ctx.params;
  const { app, response } = await member(id, true);
  if (!app) return response;
  const body = (await request.json().catch(() => ({}))) as { hourlyUsd?: unknown };
  if (!("hourlyUsd" in body)) return Response.json({ error: "Choose Automatic, Off, or an amount an hour." }, { status: 400 });
  const error = await saveGuard(id, app.user.id, body.hourlyUsd);
  if (error) return Response.json({ error }, { status: 400 });
  await audit({
    actorId: app.user.id,
    actorEmail: app.user.email,
    workspaceId: id,
    action: "workspace.spend_guard_changed",
    targetType: "workspace",
    targetId: id,
    details: { hourlyUsd: body.hourlyUsd === null ? "automatic" : (body.hourlyUsd as number) },
  });
  return Response.json(await guardStatus(id));
}

export async function POST(request: Request, ctx: RouteContext<"/api/workspaces/[id]/spend-guard">) {
  const { id } = await ctx.params;
  const { app, response } = await member(id, true);
  if (!app) return response;
  const body = (await request.json().catch(() => ({}))) as { action?: unknown };
  if (body.action !== "resume") return Response.json({ error: "Unknown action." }, { status: 400 });
  const error = await resumeGuard(id, app.user.id);
  if (error) return Response.json({ error }, { status: 400 });
  await audit({ actorId: app.user.id, actorEmail: app.user.email, workspaceId: id, action: "workspace.spend_guard_resumed", targetType: "workspace", targetId: id, details: {} });
  return Response.json(await guardStatus(id));
}
