import "server-only";
import { routes } from "@/config/routes";
import { sendEmail } from "@/lib/email/mailer";
import { workspaceDecisionEmail, workspaceRequestEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { audit, notifyInApp, platformAdmins } from "./account";
import { AdminError, type AdminContext } from "./admin";

/**
 * New workspaces need a platform administrator's approval (see the SQL file
 * 20261209120000_workspace_requests.sql). This file tells the administrators about a request
 * and carries out their decision.
 */

export const WORKSPACE_REQUESTS_LINK = `${routes.admin}/registrations#workspace-requests`;

export type WorkspaceRequestRow = { id: string; name: string; createdAt: string; userId: string; userName: string; userEmail: string; ownedWorkspaces: number };

/** Bell + email to every platform administrator. Once per request, safe to call again. */
export async function notifyAdminsOfWorkspaceRequest(requestId: string) {
  if (!isAdminConfigured()) return;
  const db = getSupabaseAdmin();
  const { data: claimed } = await db
    .from("workspace_requests")
    .update({ admins_notified_at: new Date().toISOString() })
    .eq("id", requestId)
    .eq("status", "pending")
    .is("admins_notified_at", null)
    .select("user_id, name");
  const request = claimed?.[0];
  if (!request) return;
  const { data: profile } = await db.from("profiles").select("email, full_name").eq("id", request.user_id).maybeSingle();
  if (!profile) return;
  const who = profile.full_name || profile.email;
  const admins = await platformAdmins();
  await notifyInApp(
    admins.map((a) => ({ userId: a.id, kind: "info" as const, title: "New workspace waiting for approval", body: `${who} asked for "${request.name}"`, link: WORKSPACE_REQUESTS_LINK })),
  );
  await Promise.all(
    admins.map((a) =>
      sendEmail(workspaceRequestEmail({ to: a.email, name: who, email: profile.email, workspace: request.name, url: `${serverOrigin()}${WORKSPACE_REQUESTS_LINK}` })),
    ),
  );
}

/** Requests waiting for a decision, oldest first, with who asked. */
export async function listWorkspaceRequests(ctx: AdminContext): Promise<WorkspaceRequestRow[]> {
  const { data: requests } = await ctx.db
    .from("workspace_requests")
    .select("id, name, created_at, user_id")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(200);
  if (!requests?.length) return [];
  const ids = [...new Set(requests.map((r) => r.user_id))];
  const [{ data: profiles }, { data: owned }] = await Promise.all([
    ctx.db.from("profiles").select("id, email, full_name").in("id", ids),
    ctx.db.from("workspace_members").select("user_id").eq("role", "owner").in("user_id", ids),
  ]);
  return requests.map((r) => {
    const p = profiles?.find((x) => x.id === r.user_id);
    return {
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      userId: r.user_id,
      userName: p?.full_name || p?.email || "Unknown",
      userEmail: p?.email ?? "",
      ownedWorkspaces: (owned ?? []).filter((o) => o.user_id === r.user_id).length,
    };
  });
}

/** Approves (creates the workspace, the person as owner) or declines a request, and tells the person. */
export async function decideWorkspaceRequest(ctx: AdminContext, requestId: string, approve: boolean, reason: string | null) {
  const { data: request } = await ctx.db.from("workspace_requests").select("user_id, name, status").eq("id", requestId).maybeSingle();
  if (!request) throw new AdminError("Request not found.");
  const { data: workspaceId, error } = await ctx.db.rpc("decide_workspace_request", {
    p_request: requestId,
    p_admin: ctx.user.id,
    p_approve: approve,
    p_reason: reason ?? undefined,
  });
  if (error) throw new AdminError(error.message.replace(/^.*?:\s*/, "") || "Couldn't save the decision.");

  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: workspaceId ?? undefined,
    action: approve ? "workspace.request_approved" : "workspace.request_declined",
    targetType: "user",
    targetId: request.user_id,
    details: { name: request.name, reason },
  });

  const { data: profile } = await ctx.db.from("profiles").select("email").eq("id", request.user_id).maybeSingle();
  // Opening Baba with ?workspace= isn't a thing: the person switches from the workspace menu
  const url = `${serverOrigin()}${approve ? routes.dashboard : routes.ask}`;
  await notifyInApp([
    approve
      ? { userId: request.user_id, workspaceId: workspaceId ?? undefined, kind: "success", title: `${request.name} is ready`, body: "Your new workspace was approved. Switch to it from the workspace menu.", link: routes.dashboard }
      : { userId: request.user_id, kind: "info", title: "Workspace request not approved", body: reason ? `${request.name}: ${reason}` : request.name },
  ]);
  if (profile) await sendEmail(workspaceDecisionEmail({ to: profile.email, workspace: request.name, approved: approve, reason, url }));
  return workspaceId;
}
