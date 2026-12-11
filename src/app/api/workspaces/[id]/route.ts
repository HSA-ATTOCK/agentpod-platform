import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { deleteWorkspaceCompletely } from "@/lib/platform/workspace-delete";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * DELETE /api/workspaces/[id] — body: { confirm: "<the workspace's exact name>", reason? }
 * The workspace's owner deletes it (Settings → Workspace → Delete workspace). Runs on the server so
 * its paid plan is cancelled with Stripe first, its websites go offline and the other members are
 * told (see lib/platform/workspace-delete).
 */
export async function DELETE(request: Request, ctx: RouteContext<"/api/workspaces/[id]">) {
  const { id } = await ctx.params;
  const app = await getAppContext();
  if (!app) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(app);
  if (down) return down;
  const membership = app.workspaces.find((w) => w.id === id);
  if (membership?.role !== "owner") return Response.json({ error: "Only the workspace's owner can delete it." }, { status: 403 });
  const body = (await request.json().catch(() => ({}))) as { confirm?: unknown; reason?: unknown };
  const confirm = typeof body.confirm === "string" ? body.confirm : "";
  const reason = typeof body.reason === "string" ? body.reason : null;

  if (!isAdminConfigured()) {
    // Without the secret key: a plain delete (Row Level Security checks the owner); nothing else to clean up here
    if (confirm.trim() !== membership.name.trim()) return Response.json({ error: "Type the workspace's name exactly to confirm." }, { status: 400 });
    const { data, error } = await app.supabase.from("workspaces").delete().eq("id", id).select("id");
    if (error || !data?.length) return Response.json({ error: "Couldn't delete the workspace. Only the owner can do this." }, { status: 403 });
    return Response.json({ ok: true });
  }
  try {
    await deleteWorkspaceCompletely({ workspaceId: id, confirmName: confirm, reason, actor: { id: app.user.id, email: app.user.email }, by: "owner" });
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Couldn't delete the workspace. Please try again." }, { status: 400 });
  }
}
