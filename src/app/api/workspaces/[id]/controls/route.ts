import { saveControls } from "@/lib/baba/workspace-controls";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { audit } from "@/lib/platform/account";

/**
 * PATCH /api/workspaces/[id]/controls — body: { autoTopupUsd?, retentionDays?, twoPerson? }
 * An owner or admin changes the workspace's automatic top-up allowance (Settings → AI & spending)
 * or how long chats are kept (Settings → Workspace). Only an owner can change which risky steps need
 * a second person (twoPerson). Only Baba's server can write these.
 */
export async function PATCH(request: Request, ctx: RouteContext<"/api/workspaces/[id]/controls">) {
  const { id } = await ctx.params;
  const app = await getAppContext();
  if (!app) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(app);
  if (down) return down;
  const membership = app.workspaces.find((w) => w.id === id);
  if (membership?.role !== "owner" && membership?.role !== "admin") {
    return Response.json({ error: "Only the workspace's owner or an admin can change this." }, { status: 403 });
  }
  const body = (await request.json().catch(() => ({}))) as { autoTopupUsd?: unknown; retentionDays?: unknown; twoPerson?: unknown };
  if (body.twoPerson !== undefined && membership.role !== "owner") {
    return Response.json({ error: "Only the workspace's owner can change two-person approval." }, { status: 403 });
  }
  const error = await saveControls(id, app.user.id, { autoTopupUsd: body.autoTopupUsd, retentionDays: body.retentionDays, twoPerson: body.twoPerson });
  if (error) return Response.json({ error }, { status: 400 });
  await audit({
    actorId: app.user.id,
    actorEmail: app.user.email,
    workspaceId: id,
    action: "workspace.controls_changed",
    targetType: "workspace",
    targetId: id,
    details: {
      ...(body.autoTopupUsd !== undefined && { autoTopupUsd: body.autoTopupUsd }),
      ...(body.retentionDays !== undefined && { retentionDays: body.retentionDays }),
      ...(body.twoPerson !== undefined && { twoPerson: body.twoPerson }),
    },
  });
  return Response.json({ ok: true });
}
