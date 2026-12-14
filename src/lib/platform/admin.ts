import "server-only";
import { revalidateTag } from "next/cache";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { routes } from "@/config/routes";
import { babaConfig, getClaude } from "@/lib/baba/server";
import { getAppContext, type AppContext } from "@/lib/data/context";
import { isEmailConfigured, sendEmail } from "@/lib/email/mailer";
import { accountDecisionEmail, adminPasswordResetEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { cancelSubscriptionsFor, isMissingColumn } from "@/lib/billing/stripe";
import { emailMaintenanceVisitors } from "./maintenance";
import { deleteWorkspaceCompletely } from "./workspace-delete";
import type { ExternalModel } from "@/lib/ai/gateway";
import type { Json, TablesUpdate } from "@/types/database";
import { audit, notifyInApp, type AccountStatus } from "./account";

/**
 * Master administration (PRD §3.1, §15). Everything here runs on the server with the
 * secret key, AFTER checking that the signed-in person is an approved platform admin.
 * There is no way to reach these actions from the browser without that check.
 */

export type AdminContext = AppContext & { db: ReturnType<typeof getSupabaseAdmin> };

/** For admin pages: a 404 for everyone who isn't a platform administrator. */
export async function requirePlatformAdmin(): Promise<AdminContext> {
  const ctx = await getAppContext();
  if (!ctx?.isPlatformAdmin || !isAdminConfigured()) notFound();
  return { ...ctx, db: getSupabaseAdmin() };
}

/** For admin API routes: the context, or an error Response. */
export async function adminGate(): Promise<{ ok: true; ctx: AdminContext } | { ok: false; response: Response }> {
  const ctx = await getAppContext();
  if (!ctx) return { ok: false, response: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  if (!ctx.isPlatformAdmin) return { ok: false, response: Response.json({ error: "Not allowed." }, { status: 403 }) };
  if (!isAdminConfigured()) {
    return { ok: false, response: Response.json({ error: "SUPABASE_SECRET_KEY isn't set on the server." }, { status: 503 }) };
  }
  return { ok: true, ctx: { ...ctx, db: getSupabaseAdmin() } };
}

export class AdminError extends Error {}

const actor = (ctx: AdminContext) => ({ actorId: ctx.user.id, actorEmail: ctx.user.email });

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export async function setAccountStatus(ctx: AdminContext, userId: string, status: AccountStatus, reason: string | null) {
  if (userId === ctx.user.id && status !== "approved") throw new AdminError("You can't change your own account's status.");
  const { data: before } = await ctx.db.from("platform_accounts").select("status, is_admin").eq("user_id", userId).maybeSingle();
  if (!before) throw new AdminError("Account not found.");
  const { error } = await ctx.db
    .from("platform_accounts")
    .update({
      status,
      status_reason: reason?.slice(0, 500) || null,
      reviewed_by: ctx.user.id,
      reviewed_at: new Date().toISOString(),
      // A suspended or rejected admin loses admin rights
      ...(status !== "approved" ? { is_admin: false } : {}),
    })
    .eq("user_id", userId);
  if (error) throw new AdminError(error.message);

  await audit({ ...actor(ctx), action: `account.${status}`, targetType: "user", targetId: userId, details: { from: before.status, reason } });

  // Tell the person (email + bell) about approvals, rejections and suspensions
  const decision = status === "approved" ? "approved" : status === "rejected" ? "rejected" : status === "suspended" ? "suspended" : null;
  if (decision && before.status !== status) {
    const { data: profile } = await ctx.db.from("profiles").select("email").eq("id", userId).maybeSingle();
    if (profile) {
      await sendEmail(
        accountDecisionEmail({
          to: profile.email,
          decision,
          reason,
          url: decision === "approved" ? `${serverOrigin()}${routes.ask}` : `${serverOrigin()}/contact`,
        }),
      );
    }
    if (decision === "approved") {
      await notifyInApp([{ userId, kind: "success", title: "Welcome to Baba", body: "Your account was approved.", link: routes.ask }]);
    }
  }
}

export async function setPlatformAdmin(ctx: AdminContext, userId: string, isAdmin: boolean) {
  if (userId === ctx.user.id && !isAdmin) throw new AdminError("You can't remove your own admin rights here (use npm run admin:bootstrap -- --remove).");
  const { data: account } = await ctx.db.from("platform_accounts").select("status").eq("user_id", userId).maybeSingle();
  if (!account) throw new AdminError("Account not found.");
  if (isAdmin && account.status !== "approved") throw new AdminError("Approve the account before making it an administrator.");
  const { error } = await ctx.db.from("platform_accounts").update({ is_admin: isAdmin }).eq("user_id", userId);
  if (error) throw new AdminError(error.message);
  await audit({ ...actor(ctx), action: isAdmin ? "admin.granted" : "admin.revoked", targetType: "user", targetId: userId });
}

export async function sendPasswordReset(ctx: AdminContext, userId: string) {
  const { data: profile } = await ctx.db.from("profiles").select("email").eq("id", userId).maybeSingle();
  if (!profile) throw new AdminError("Account not found.");
  if (!isEmailConfigured()) throw new AdminError("Email sending isn't set up on the server (GMAIL_USER / GMAIL_APP_PASSWORD).");
  // The secret-key client can't start the normal browser flow (its link would land without a code),
  // so make a one-time link here that /auth/callback checks itself, and email it from Baba.
  const { data, error } = await ctx.db.auth.admin.generateLink({ type: "recovery", email: profile.email });
  const tokenHash = data?.properties?.hashed_token;
  if (error || !tokenHash) throw new AdminError(error?.message ?? "Couldn't make a reset link.");
  const url = new URL(routes.authCallback, serverOrigin());
  url.searchParams.set("token_hash", tokenHash);
  url.searchParams.set("type", "recovery");
  url.searchParams.set("next", routes.resetPassword);
  if (!(await sendEmail(adminPasswordResetEmail({ to: profile.email, url: url.toString() })))) {
    throw new AdminError("Couldn't send the email. Please try again.");
  }
  await audit({ ...actor(ctx), action: "account.password_reset_sent", targetType: "user", targetId: userId });
}

/** The platform admin deletes a whole workspace (Admin → Workspaces → Delete). See lib/platform/workspace-delete. */
export async function deleteWorkspaceAsAdmin(ctx: AdminContext, workspaceId: string, confirmName: string, reason: string | null) {
  try {
    return await deleteWorkspaceCompletely({ workspaceId, confirmName, reason, actor: { id: ctx.user.id, email: ctx.user.email }, by: "admin" });
  } catch (error) {
    throw new AdminError(error instanceof Error ? error.message : "Couldn't delete the workspace.");
  }
}

export async function deleteAccount(ctx: AdminContext, userId: string) {
  if (userId === ctx.user.id) throw new AdminError("You can't delete your own account here.");
  const { data: profile } = await ctx.db.from("profiles").select("email").eq("id", userId).maybeSingle();
  // Workspaces this person owns: if they're the only member, the workspace goes with them (the
  // database cascades its data). If others are in it, the longest-standing admin (or, without one,
  // the longest-standing member) becomes the owner, so no workspace is left without an owner.
  const { data: owned } = await ctx.db.from("workspace_members").select("workspace_id").eq("user_id", userId).eq("role", "owner");
  const handedOver: { workspaceId: string; newOwner: string }[] = [];
  const removed: string[] = [];
  for (const { workspace_id } of owned ?? []) {
    const { data: others, error: membersError } = await ctx.db
      .from("workspace_members")
      .select("user_id, role, created_at")
      .eq("workspace_id", workspace_id)
      .neq("user_id", userId)
      .order("created_at", { ascending: true });
    if (membersError) throw new AdminError(membersError.message);
    if (!others?.length) {
      // Deleted only once the account itself is gone (below), so a failed delete loses nothing
      removed.push(workspace_id);
      continue;
    }
    if (others.some((m) => m.role === "owner")) continue; // another owner is already there
    const heir = others.find((m) => m.role === "admin") ?? others.find((m) => m.role === "member") ?? others[0];
    const { error: promoteError } = await ctx.db.from("workspace_members").update({ role: "owner" }).eq("workspace_id", workspace_id).eq("user_id", heir.user_id);
    if (promoteError) throw new AdminError(`Couldn't hand over a workspace before deleting: ${promoteError.message}`);
    handedOver.push({ workspaceId: workspace_id, newOwner: heir.user_id });
    await notifyInApp([{
      userId: heir.user_id,
      workspaceId: workspace_id,
      kind: "warning",
      title: "You're now the owner of this workspace",
      body: "The previous owner's account was deleted by a Baba administrator, so ownership passed to you.",
      link: routes.settings,
    }]).catch(() => {});
  }
  // Workspaces that go with the account: end their paid plans first, so nobody keeps being charged
  try {
    await cancelSubscriptionsFor(removed);
  } catch (error) {
    throw new AdminError(error instanceof Error ? error.message : "Couldn't cancel the paid plan, so nothing was deleted.");
  }
  const { error } = await ctx.db.auth.admin.deleteUser(userId);
  if (error) throw new AdminError(error.message);
  // Their own workspaces nobody else uses go with them (the database removes everything inside)
  const leftOver: string[] = [];
  for (const workspaceId of removed) {
    const { error: deleteError } = await ctx.db.from("workspaces").delete().eq("id", workspaceId);
    if (deleteError) {
      console.error("[admin] couldn't remove workspace", workspaceId, deleteError.message);
      leftOver.push(workspaceId);
    }
  }
  await audit({ ...actor(ctx), action: "account.deleted", targetType: "user", targetId: userId, details: { email: profile?.email, handedOver, removedWorkspaces: removed.filter((w) => !leftOver.includes(w)), workspacesNotRemoved: leftOver } });
}

// ---------------------------------------------------------------------------
// Workspaces (organisations): plan and limits
// ---------------------------------------------------------------------------

export type LimitsInput = {
  planId: string | null;
  monthlyLimitUsd: number | null;
  dailyLimitUsd: number | null;
  /** Spending cap per conversation for this workspace only (null = the plan's). */
  taskCapUsd: number | null;
  allowedAgents: string[] | null;
  note: string | null;
};

export async function setWorkspaceLimits(ctx: AdminContext, workspaceId: string, input: LimitsInput) {
  const { data: ws } = await ctx.db.from("workspaces").select("id, name").eq("id", workspaceId).maybeSingle();
  if (!ws) throw new AdminError("Workspace not found.");
  const { error } = await ctx.db.from("workspace_limits").upsert({
    workspace_id: workspaceId,
    plan_id: input.planId,
    monthly_limit_usd: input.monthlyLimitUsd,
    daily_limit_usd: input.dailyLimitUsd,
    task_cap_usd: input.taskCapUsd,
    allowed_agents: input.allowedAgents,
    note: input.note?.slice(0, 500) || null,
    updated_by: ctx.user.id,
    updated_at: new Date().toISOString(),
  });
  if (error) throw new AdminError(error.message);
  await audit({ ...actor(ctx), workspaceId, action: "workspace.limits_updated", targetType: "workspace", targetId: workspaceId, details: input });
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

export type PlanInput = {
  id?: string;
  key: string;
  name: string;
  description: string;
  priceLabel: string;
  stripePriceId: string | null;
  /** Pay as you go: margin on AI use in % (null = off) and the AI cost included each billing period. */
  usageMarkupPercent: number | null;
  includedUsageUsd: number;
  monthlyLimitUsd: number;
  dailyLimitUsd: number | null;
  taskCapUsd: number;
  maxWorkflows: number | null;
  maxIntegrations: number | null;
  maxPreviews: number | null;
  allowedAgents: string[] | null;
  features: string[];
  isPublic: boolean;
  active: boolean;
  sort: number;
};

export async function savePlan(ctx: AdminContext, input: PlanInput) {
  const row = {
    key: input.key,
    name: input.name,
    description: input.description,
    price_label: input.priceLabel,
    stripe_price_id: input.stripePriceId,
    monthly_limit_usd: input.monthlyLimitUsd,
    daily_limit_usd: input.dailyLimitUsd,
    task_cap_usd: input.taskCapUsd,
    max_workflows: input.maxWorkflows,
    max_integrations: input.maxIntegrations,
    max_previews: input.maxPreviews,
    allowed_agents: input.allowedAgents,
    features: input.features,
    is_public: input.isPublic,
    active: input.active,
    sort: input.sort,
  };
  // Stripe tells Baba which plan a payment is for by its price: two plans can't share one
  if (input.stripePriceId) {
    let others = ctx.db.from("subscription_plans").select("name").eq("stripe_price_id", input.stripePriceId);
    if (input.id) others = others.neq("id", input.id);
    const { data: clash } = await others.limit(1);
    if (clash?.length) throw new AdminError(`The plan "${clash[0].name}" already uses that Stripe price. Each plan needs its own price.`);
  }
  const write = (values: typeof row & { usage_markup_percent?: number | null; included_usage_usd?: number }) =>
    input.id
      ? ctx.db.from("subscription_plans").update(values).eq("id", input.id).select("id").single()
      : ctx.db.from("subscription_plans").insert(values).select("id").single();
  let { data, error } = await write({ ...row, usage_markup_percent: input.usageMarkupPercent, included_usage_usd: input.includedUsageUsd });
  if (isMissingColumn(error)) {
    // Before the usage billing database update: fine, unless pay as you go was asked for
    if (input.usageMarkupPercent !== null || input.includedUsageUsd > 0) throw new AdminError("Pay as you go needs the database update 20270125090000_usage_billing.sql. Run it, then save again.");
    ({ data, error } = await write(row));
  }
  if (error || !data) throw new AdminError(error?.code === "23505" ? "A plan with that key already exists." : (error?.message ?? "Couldn't save the plan."));
  await audit({ ...actor(ctx), action: input.id ? "plan.updated" : "plan.created", targetType: "plan", targetId: data.id, details: { ...row, usage_markup_percent: input.usageMarkupPercent, included_usage_usd: input.includedUsageUsd } });
  // The public pricing (home page, /pricing) shows the new details
  revalidateTag("public-plans", "max");
}

// ---------------------------------------------------------------------------
// Platform settings
// ---------------------------------------------------------------------------

export type SettingsInput = {
  requireApproval: boolean;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  announcement: string | null;
  defaultMonthlyLimitUsd: number;
  defaultTaskCapUsd: number;
  externalModels: ExternalModel[];
};

export async function saveSettings(ctx: AdminContext, input: SettingsInput) {
  const patch: TablesUpdate<"platform_settings"> = {
    require_approval: input.requireApproval,
    maintenance_mode: input.maintenanceMode,
    maintenance_message: input.maintenanceMessage.slice(0, 500) || "Baba is down for maintenance.",
    announcement: input.announcement?.slice(0, 500) || null,
    default_monthly_limit_usd: input.defaultMonthlyLimitUsd,
    default_task_cap_usd: input.defaultTaskCapUsd,
    external_models: input.externalModels as unknown as Json,
    updated_by: ctx.user.id,
    updated_at: new Date().toISOString(),
  };
  const { data: before } = await ctx.db.from("platform_settings").select("maintenance_mode").eq("id", 1).single();
  const { error } = await ctx.db.from("platform_settings").update(patch).eq("id", 1);
  if (error) throw new AdminError(error.message);
  // Maintenance just ended: email the people who tried to use Baba meanwhile (only them), after
  // the response so the admin doesn't wait for the emails
  if (before?.maintenance_mode && !input.maintenanceMode) after(() => emailMaintenanceVisitors());
  revalidateTag("landing", "max");
  await audit({ ...actor(ctx), action: "settings.updated", targetType: "platform", details: patch });
}

// ---------------------------------------------------------------------------
// Agents: switching a specialist off removes it from Baba's team on Claude itself
// ---------------------------------------------------------------------------

export async function setAgentEnabled(ctx: AdminContext, key: string, enabled: boolean) {
  const { data: agent } = await ctx.db.from("agent_registry").select("key, category").eq("key", key).maybeSingle();
  if (!agent) throw new AdminError("Agent not found.");
  if (agent.category === "orchestrator") throw new AdminError("Baba itself can't be switched off here. Use maintenance mode instead.");
  const { error } = await ctx.db
    .from("agent_registry")
    .update({ enabled, updated_by: ctx.user.id, updated_at: new Date().toISOString() })
    .eq("key", key);
  if (error) throw new AdminError(error.message);
  const roster = await applyAgentRoster(ctx);
  await audit({ ...actor(ctx), action: enabled ? "agent.enabled" : "agent.disabled", targetType: "agent", targetId: key, details: { roster } });
}

/**
 * Rewrites Baba's team on Claude to the enabled specialists. New conversations use it
 * straight away; older conversations keep the team they started with.
 */
export async function applyAgentRoster(ctx: AdminContext) {
  const { agentId } = babaConfig();
  if (!agentId || !process.env.ANTHROPIC_API_KEY) throw new AdminError("Baba isn't set up on this server (run npm run baba:setup).");
  const { data: rows } = await ctx.db
    .from("agent_registry")
    .select("key, claude_agent_id, enabled, category, sort")
    .eq("category", "specialist")
    .order("sort");
  const enabled = (rows ?? []).filter((r) => r.enabled && r.claude_agent_id);
  const updated = await getClaude().beta.agents.update(agentId, {
    multiagent: {
      type: "multiagent_20261001",
      subagents: {
        type: "enabled",
        predefined_agents: [...enabled.map((r) => r.claude_agent_id!), { type: "self" }],
        inline_agents: { type: "disabled" },
      },
      workflows: { type: "disabled" },
    },
  } as Parameters<ReturnType<typeof getClaude>["beta"]["agents"]["update"]>[1]);
  await ctx.db.from("agent_registry").update({ claude_agent_version: updated.version }).eq("category", "orchestrator");
  return enabled.map((r) => r.key);
}

// ---------------------------------------------------------------------------
// Models: the admin picks each agent's model; it's applied to the agent on Claude straight away
// ---------------------------------------------------------------------------

export const ADMIN_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] as const;
export const ADMIN_EFFORTS = ["low", "medium", "high"] as const;

export async function setAgentModel(ctx: AdminContext, key: string, model: string | null, effort: string | null) {
  if (model !== null && !(ADMIN_MODELS as readonly string[]).includes(model)) throw new AdminError("Unknown model.");
  if (effort !== null && !(ADMIN_EFFORTS as readonly string[]).includes(effort)) throw new AdminError("Unknown effort level.");
  const { data: agent } = await ctx.db.from("agent_registry").select("key, name, category, claude_agent_id").eq("key", key).maybeSingle();
  if (!agent?.claude_agent_id) throw new AdminError("Agent not found (run npm run baba:setup first).");
  const claude = getClaude();
  type Update = Parameters<ReturnType<typeof getClaude>["beta"]["agents"]["update"]>[1];
  let target: { id: string; effort: string };
  if (model) {
    target = { id: model, effort: effort ?? "medium" };
  } else {
    // "Default": back to the model in baba/team.mjs, which npm run baba:setup keeps on the agent itself
    const current = await claude.beta.agents.retrieve(agent.claude_agent_id);
    const defaultModel = current.metadata?.baba_default_model;
    if (!defaultModel) throw new AdminError("Run npm run baba:setup once so the default model is known, then choose Default again.");
    target = { id: defaultModel, effort: current.metadata?.baba_default_effort || "medium" };
  }
  const updated = await claude.beta.agents.update(agent.claude_agent_id, { model: { id: target.id, effort: target.effort } } as Update);
  const { error } = await ctx.db
    .from("agent_registry")
    .update({
      model,
      effort: model ? target.effort : null,
      claude_agent_version: updated.version,
      updated_by: ctx.user.id,
      updated_at: new Date().toISOString(),
    })
    .eq("key", key);
  if (error) throw new AdminError(error.message);
  // Baba's team points at a fixed version of each specialist (the one current when the team was
  // last saved). Save it again so new chats use the specialist's new version, with this model.
  if (agent.category === "specialist") await applyAgentRoster(ctx);
  await audit({ ...actor(ctx), action: "agent.model_changed", targetType: "agent", targetId: key, details: { model, effort } });
}
