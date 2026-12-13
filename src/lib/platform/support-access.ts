import "server-only";
import { routes } from "@/config/routes";
import { sendEmail } from "@/lib/email/mailer";
import { babaNoticeEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { audit, notifyInApp } from "./account";
import type { AdminContext } from "./admin";
import { isId } from "./admin-workspace";
import { joinPlan, supportChatLink, supportExpiry, supportNotice } from "./support-access-core";
import { warnMissingUpdateOnce } from "./db-updates";

/**
 * Baba support: a platform administrator joins a customer's workspace to see and use its chats like
 * a member (send messages, answer Baba's questions, approve its steps), then leaves. Joining adds an
 * ordinary member row, so every database rule that protects workspaces keeps applying: nothing here
 * goes around them. Never as a workspace admin (no team, billing or settings changes). Access runs out
 * after 24 hours (pruneSupportAccess, hourly). The workspace's owners are told, the join and the leave
 * are in the workspace's own audit log, and messages written meanwhile are marked "Baba support" by
 * the database (see migration 20270115090000_support_access.sql).
 */

export type SupportStatus = { expiresAt: string } | null;

const missing = (error: { code?: string; message?: string } | null) =>
  Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /support_access/.test(error.message ?? "")));

/** This admin's support access to the workspace, if any (still running). */
export async function supportStatus(ctx: AdminContext, workspaceId: string): Promise<SupportStatus> {
  if (!isId(workspaceId)) return null;
  const { data, error } = await ctx.db.from("support_access").select("expires_at").eq("workspace_id", workspaceId).eq("user_id", ctx.user.id).maybeSingle();
  if (error) {
    if (missing(error)) warnMissingUpdateOnce("Admin support access", "support_access");
    return null;
  }
  return data && new Date(data.expires_at).getTime() > Date.now() ? { expiresAt: data.expires_at } : null;
}

/** For the app's banner: the signed-in person's support access to the workspace they're in. */
export async function mySupportAccess(userId: string, workspaceId: string): Promise<SupportStatus> {
  if (!isAdminConfigured()) return null;
  const { data } = await getSupabaseAdmin().from("support_access").select("expires_at").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  return data && new Date(data.expires_at).getTime() > Date.now() ? { expiresAt: data.expires_at } : null;
}

export class SupportError extends Error {}

/**
 * Joins the workspace as a member through support (or renews 24 hours). A real member is left as
 * they are. Returns where to go next.
 */
export async function joinAsSupport(ctx: AdminContext, workspaceId: string, chatId?: string) {
  if (!isId(workspaceId)) throw new SupportError("Workspace not found.");
  const [{ data: ws }, { data: member }, { data: support, error: supportError }] = await Promise.all([
    ctx.db.from("workspaces").select("id, name").eq("id", workspaceId).maybeSingle(),
    ctx.db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", ctx.user.id).maybeSingle(),
    ctx.db.from("support_access").select("expires_at").eq("workspace_id", workspaceId).eq("user_id", ctx.user.id).maybeSingle(),
  ]);
  if (!ws) throw new SupportError("Workspace not found.");
  if (supportError) {
    if (missing(supportError)) {
      warnMissingUpdateOnce("Admin support access", "support_access");
      throw new SupportError("Run the database update 20270115090000_support_access.sql first (Admin → System health lists it).");
    }
    throw new SupportError("Couldn't check your access. Please try again.");
  }
  const link = supportChatLink(workspaceId, chatId);
  const plan = joinPlan({ role: member?.role ?? null, support: Boolean(support) });
  if (plan === "already_member") return { status: "member" as const, link, expiresAt: null };

  const expiresAt = supportExpiry();
  // The support row first: if adding the member fails, nothing is left behind that never runs out
  const { error: rowError } = await ctx.db
    .from("support_access")
    .upsert({ workspace_id: workspaceId, user_id: ctx.user.id, joined_at: new Date().toISOString(), expires_at: expiresAt.toISOString() }, { onConflict: "workspace_id,user_id" });
  if (rowError) throw new SupportError("Couldn't join the workspace. Please try again.");
  if (plan === "join") {
    const { error: memberError } = await ctx.db.from("workspace_members").insert({ workspace_id: workspaceId, user_id: ctx.user.id, role: "member" });
    // 23505: added a moment ago (a second click); anything else undoes the support row
    if (memberError && memberError.code !== "23505") {
      await ctx.db.from("support_access").delete().eq("workspace_id", workspaceId).eq("user_id", ctx.user.id);
      throw new SupportError("Couldn't join the workspace. Please try again.");
    }
  }

  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId,
    action: "admin.support_joined",
    targetType: "workspace",
    targetId: workspaceId,
    details: { expiresAt: expiresAt.toISOString(), renewed: plan === "renew" },
  });
  if (plan === "join") await tellOwners(ctx, ws, expiresAt);
  return { status: plan === "join" ? ("joined" as const) : ("renewed" as const), link, expiresAt: expiresAt.toISOString() };
}

async function tellOwners(ctx: AdminContext, ws: { id: string; name: string }, expiresAt: Date) {
  const notice = supportNotice({ adminName: ctx.user.fullName || "Someone", workspaceName: ws.name, expiresAt });
  const { data: owners } = await ctx.db.from("workspace_members").select("user_id").eq("workspace_id", ws.id).eq("role", "owner");
  const ids = (owners ?? []).map((o) => o.user_id).filter((id) => id !== ctx.user.id);
  if (!ids.length) return;
  const link = `${routes.settings}?tab=team`;
  await notifyInApp(ids.map((userId) => ({ userId, workspaceId: ws.id, title: notice.title, body: notice.message, link })));
  const { data: profiles } = await ctx.db.from("profiles").select("email").in("id", ids);
  await Promise.all((profiles ?? []).map((p) => sendEmail(babaNoticeEmail({ to: p.email, title: notice.title, message: notice.message, url: `${serverOrigin()}${link}` }))));
}

/** Leaves a workspace joined through support. A real membership is never removed here. */
export async function leaveSupport(ctx: AdminContext, workspaceId: string) {
  if (!isId(workspaceId)) throw new SupportError("Workspace not found.");
  const { data: support } = await ctx.db.from("support_access").select("user_id").eq("workspace_id", workspaceId).eq("user_id", ctx.user.id).maybeSingle();
  if (!support) throw new SupportError("You didn't join this workspace through support, so there's nothing to leave here.");
  await removeSupport(workspaceId, ctx.user.id);
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId,
    action: "admin.support_left",
    targetType: "workspace",
    targetId: workspaceId,
  });
}

async function removeSupport(workspaceId: string, userId: string) {
  const db = getSupabaseAdmin();
  // The membership first: if that fails the support row stays, so the next clean-up tries again
  const { error } = await db.from("workspace_members").delete().eq("workspace_id", workspaceId).eq("user_id", userId).neq("role", "owner");
  if (error) throw new SupportError("Couldn't leave the workspace. Please try again.");
  await db.from("support_access").delete().eq("workspace_id", workspaceId).eq("user_id", userId);
}

/** Hourly: support access that has run out is removed (membership and row). */
export async function pruneSupportAccess() {
  if (!isAdminConfigured()) return;
  const { data, error } = await getSupabaseAdmin().from("support_access").select("workspace_id, user_id").lte("expires_at", new Date().toISOString()).limit(200);
  if (error) {
    if (missing(error)) warnMissingUpdateOnce("Admin support access", "support_access");
    return;
  }
  for (const row of data ?? []) {
    try {
      await removeSupport(row.workspace_id, row.user_id);
      await audit({ actorId: null, workspaceId: row.workspace_id, action: "admin.support_left", targetType: "workspace", targetId: row.workspace_id, details: { userId: row.user_id, reason: "expired" } });
    } catch (e) {
      console.error("[support] couldn't remove expired access:", e instanceof Error ? e.message : e);
    }
  }
}
