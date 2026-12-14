import "server-only";
import type { AppContext } from "@/lib/data/context";
import { isMissingColumn, isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { autoTopupCents } from "./auto-topup";
import { conversationCapCents, monthlyLimitReached, monthlySpendCents, type ConversationRow } from "./conversations";
import { carryFrom } from "./model-switch";
import { getClaude } from "./server";
import { workspaceManagers } from "./two-person";
import { readTwoPersonKinds, type TwoPersonKind } from "./two-person-core";

/**
 * Workspace controls set by an owner or admin (supabase/migrations/20270118090000_workspace_controls.sql):
 * the automatic top-up allowance and how long chats are kept. Only Baba's server reads and writes them.
 */
export type WorkspaceControls = {
  /** Automatic top-up allowance per chat per month, in dollars (0: off). */
  autoTopupUsd: number;
  /** Chats with no activity for this many days are deleted; null keeps everything. */
  retentionDays: number | null;
  /** Risky steps that need an OK from a second owner or admin (Settings → Workspace); empty: off. */
  twoPerson: TwoPersonKind[];
  /** False until the two-person database update has been run (that setting can't be saved yet). */
  twoPersonReady: boolean;
  /** False until the database update has been run (the settings can't be saved yet). */
  ready: boolean;
};

const OFF: WorkspaceControls = { autoTopupUsd: 0, retentionDays: null, twoPerson: [], twoPersonReady: false, ready: false };

export async function readControls(workspaceId: string): Promise<WorkspaceControls> {
  if (!isAdminConfigured()) return OFF;
  const db = getSupabaseAdmin();
  const full = await db.from("workspace_controls").select("auto_topup_usd, retention_days, two_person").eq("workspace_id", workspaceId).maybeSingle();
  let data: { auto_topup_usd: number; retention_days: number | null; two_person?: string[] } | null = full.data;
  let error = full.error;
  let twoPersonReady = true;
  if (isMissingColumn(error)) {
    // Before 20270126090000_two_person_approval.sql: everything else still works
    twoPersonReady = false;
    ({ data, error } = await db.from("workspace_controls").select("auto_topup_usd, retention_days").eq("workspace_id", workspaceId).maybeSingle());
  }
  if (error) {
    if (isMissingTable(error)) warnMissingUpdateOnce("Automatic top-ups and chat retention", "workspace_controls");
    else console.error("[controls] read", error.message);
    return OFF;
  }
  return {
    autoTopupUsd: Number(data?.auto_topup_usd ?? 0),
    retentionDays: data?.retention_days ?? null,
    twoPerson: readTwoPersonKinds(data?.two_person),
    twoPersonReady,
    ready: true,
  };
}

/** Checks and saves new controls. Returns an error message for the person, or null when saved. */
export async function saveControls(workspaceId: string, userId: string, patch: { autoTopupUsd?: unknown; retentionDays?: unknown; twoPerson?: unknown }) {
  const row: { auto_topup_usd?: number; retention_days?: number | null; two_person?: string[] } = {};
  if (patch.autoTopupUsd !== undefined) {
    const usd = Number(patch.autoTopupUsd);
    if (typeof patch.autoTopupUsd !== "number" || !Number.isFinite(usd) || usd < 0 || usd > 1000) return "Enter an amount between 0 and 1000.";
    row.auto_topup_usd = Math.round(usd * 100) / 100;
  }
  if (patch.retentionDays !== undefined) {
    const days = patch.retentionDays;
    if (days !== null && (typeof days !== "number" || !Number.isInteger(days) || days < 30 || days > 3650)) return "Choose how long to keep chats.";
    row.retention_days = days as number | null;
  }
  if (patch.twoPerson !== undefined) {
    if (!Array.isArray(patch.twoPerson) || patch.twoPerson.some((k) => typeof k !== "string")) return "Choose which steps need a second person.";
    const kinds = readTwoPersonKinds(patch.twoPerson);
    if (kinds.length !== new Set(patch.twoPerson).size) return "Choose which steps need a second person.";
    row.two_person = kinds;
  }
  if (!isAdminConfigured()) return "This needs Baba's server key (SUPABASE_SECRET_KEY).";
  if (row.two_person?.length && (await workspaceManagers(workspaceId)).length < 2) {
    return "Two-person approval needs at least two owners or admins. Invite or promote someone in Team first.";
  }
  const { error } = await getSupabaseAdmin()
    .from("workspace_controls")
    .upsert({ workspace_id: workspaceId, ...row, updated_at: new Date().toISOString(), updated_by: userId }, { onConflict: "workspace_id" });
  if (error) {
    if (isMissingTable(error)) return "Run the database update 20270118090000_workspace_controls.sql first (Admin → System health).";
    if (row.two_person && isMissingColumn(error)) return "Run the database update 20270126090000_two_person_approval.sql first (Admin → System health).";
    console.error("[controls] save", error.message);
    return "Couldn't save. Please try again.";
  }
  return null;
}

/** Notes a raise of a chat's cap (Continue, or automatic). Never fails the raise itself. */
export async function recordCapRaise(row: { workspaceId: string; conversationId: string; cents: number; automatic: boolean; userId: string | null }) {
  if (!isAdminConfigured()) return;
  const { error } = await getSupabaseAdmin().from("chat_cap_raises").insert({
    workspace_id: row.workspaceId,
    conversation_id: row.conversationId,
    cents: Math.round(row.cents),
    automatic: row.automatic,
    user_id: row.userId,
  });
  if (error && !isMissingTable(error)) console.error("[controls] cap raise", error.message);
}

function monthStartIso() {
  const start = new Date();
  start.setUTCDate(1);
  start.setUTCHours(0, 0, 0, 0);
  return start.toISOString();
}

/**
 * A chat just reached its cap: raise it automatically when the workspace allows (within its allowance
 * per chat per month and its monthly limit). Returns the cents added; 0 leaves it paused for a person.
 */
export async function automaticTopup({ ctx, conversation, taskId }: { ctx: AppContext; conversation: ConversationRow; taskId?: string }) {
  const sessionId = conversation.claude_session_id;
  if (!sessionId || !isAdminConfigured()) return 0;
  const controls = await readControls(conversation.workspace_id);
  const allowanceCents = Math.round(controls.autoTopupUsd * 100);
  if (allowanceCents <= 0) return 0;
  if (await monthlyLimitReached(ctx)) return 0;

  const admin = getSupabaseAdmin();
  const { data: raises, error } = await admin
    .from("chat_cap_raises")
    .select("cents")
    .eq("conversation_id", conversation.id)
    .eq("automatic", true)
    .gte("created_at", monthStartIso());
  if (error) return 0;
  const usedCents = (raises ?? []).reduce((sum, r) => sum + r.cents, 0);
  const monthLimit = Math.round(ctx.workspace.monthlyLimitUsd * 100);
  const monthLeftCents = monthLimit > 0 ? Math.max(0, monthLimit - (await monthlySpendCents(ctx))) : null;
  const add = autoTopupCents({ allowanceCents, usedCents, stepCents: conversationCapCents(ctx), monthLeftCents });
  if (add <= 0) return 0;

  const claude = getClaude();
  const session = await claude.beta.sessions.retrieve(sessionId);
  if (session.status === "terminated") return 0;
  const spent = Number(session.usage.list_cost?.amount ?? session.budget?.max_list_cost.amount ?? "0");
  const newCap = Math.ceil(spent) + add;
  await claude.beta.sessions.update(sessionId, { budget: { type: "limit", max_list_cost: { amount: String(newCap), currency: "USD" } } });
  await recordCapRaise({ workspaceId: conversation.workspace_id, conversationId: conversation.id, cents: add, automatic: true, userId: null });

  // The chat's cap includes what its earlier sessions spent (after a model switch)
  const earlier = conversation.earlier_cents ?? carryFrom(session.metadata as Record<string, string> | undefined).earlierCents;
  const capCents = earlier + newCap;
  await admin.from("conversations").update({ paused: false, cap_cents: capCents }).eq("id", conversation.id);
  if (taskId) await admin.from("tasks").update({ status: "running", cap_cents: capCents }).eq("id", taskId);
  return add;
}

