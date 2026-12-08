import "server-only";
import { routes } from "@/config/routes";
import { cancelSubscriptionsFor } from "@/lib/billing/stripe";
import { isEmailConfigured, sendEmail } from "@/lib/email/mailer";
import { babaNoticeEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { removeSiteFiles } from "@/lib/sites/sites";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { audit, notifyInApp } from "./account";

export class WorkspaceDeleteError extends Error {}

/**
 * Deletes a whole workspace with everything in it: chats, tasks, files, memory, workflows,
 * connections and websites. Used by the workspace's owner (Settings → Workspace) and by the
 * platform admin (Admin → Workspaces). Callers check who may do it first. In this order, so a
 * failure part-way never leaves a paying customer without their workspace:
 * 1. its paid Stripe plan is cancelled (if Stripe can't be reached, nothing is deleted);
 * 2. its websites are taken offline and their stored files removed;
 * 3. the workspace is deleted (the database removes everything inside);
 * 4. the other members are told, in the app and by email (with the reason, if one was given).
 * `confirmName` must be the workspace's exact name, so the wrong one can't be deleted by a slip.
 * Needs the secret key (SUPABASE_SECRET_KEY).
 */
export async function deleteWorkspaceCompletely(input: {
  workspaceId: string;
  confirmName: string;
  reason?: string | null;
  actor: { id: string; email: string };
  by: "owner" | "admin";
}) {
  const db = getSupabaseAdmin();
  const { workspaceId } = input;
  const reason = input.reason?.trim().slice(0, 500) || null;
  const { data: workspace } = await db.from("workspaces").select("id, name").eq("id", workspaceId).maybeSingle();
  if (!workspace) throw new WorkspaceDeleteError("Workspace not found. It may already have been deleted.");
  if (input.confirmName.trim() !== workspace.name.trim()) throw new WorkspaceDeleteError("Type the workspace's name exactly to confirm.");

  const [{ data: members }, { data: sites }] = await Promise.all([
    db.from("workspace_members").select("user_id").eq("workspace_id", workspaceId),
    db.from("sites").select("id, slug").eq("workspace_id", workspaceId),
  ]);
  const userIds = (members ?? []).map((m) => m.user_id);

  try {
    await cancelSubscriptionsFor([workspaceId]);
  } catch (error) {
    throw new WorkspaceDeleteError(error instanceof Error ? error.message : "Couldn't cancel the workspace's paid plan, so nothing was deleted.");
  }
  // A website that can't be taken offline is noted in the audit log, but doesn't stop the delete
  const notRemoved: string[] = [];
  for (const site of sites ?? []) {
    try {
      await removeSiteFiles(site);
    } catch (error) {
      console.error("[workspace-delete] couldn't take a website offline", site.slug, error instanceof Error ? error.message : error);
      notRemoved.push(site.slug);
    }
  }
  const { data: deleted, error } = await db.from("workspaces").delete().eq("id", workspaceId).select("id");
  if (error) throw new WorkspaceDeleteError(`Couldn't delete the workspace: ${error.message}`);
  if (!deleted?.length) throw new WorkspaceDeleteError("Workspace not found. It may already have been deleted.");

  await audit({
    actorId: input.actor.id,
    actorEmail: input.actor.email,
    workspaceId,
    action: input.by === "admin" ? "workspace.deleted" : "workspace.deleted_by_owner",
    targetType: "workspace",
    targetId: workspaceId,
    details: { name: workspace.name, members: userIds.length, websites: sites?.length ?? 0, reason, ...(notRemoved.length ? { websitesNotTakenOffline: notRemoved } : {}) },
  });

  // Tell everyone else in it. The in-app note isn't tied to the workspace, which is gone.
  const others = userIds.filter((id) => id !== input.actor.id);
  if (others.length) {
    const title = `The workspace "${workspace.name}" was deleted`;
    const who = input.by === "admin" ? "A Baba administrator" : "Its owner";
    const body = `${who} deleted this workspace and everything in it.${reason ? ` Reason: ${reason}` : ""} Your Baba account and any other workspaces aren't affected.`;
    await notifyInApp(others.map((userId) => ({ userId, kind: "warning" as const, title, body, link: routes.dashboard }))).catch(() => {});
    if (isEmailConfigured()) {
      const { data: profiles } = await db.from("profiles").select("email").in("id", others);
      const url = `${serverOrigin()}${routes.dashboard}`;
      await Promise.all((profiles ?? []).map((p) => sendEmail(babaNoticeEmail({ to: p.email, title, message: body, url })).catch(() => false)));
    }
  }
  return { name: workspace.name, websitesNotTakenOffline: notRemoved };
}
