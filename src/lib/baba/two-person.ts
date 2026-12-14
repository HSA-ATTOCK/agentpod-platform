import "server-only";
import { audit, notifyInApp } from "@/lib/platform/account";
import { isMissingColumn, isMissingTable } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { canDecideSecond, readTwoPersonKinds, secondPersonReason, twoPersonKind, type TwoPersonKind } from "./two-person-core";

/**
 * Two-person approval (Settings → Workspace, owners only): a risky step needs an OK from an owner or
 * admin who isn't the person whose chat asked for it. See two-person-core.ts for which steps count.
 */

/** The workspace's owners and admins (who can give a second OK). */
export async function workspaceManagers(workspaceId: string): Promise<string[]> {
  if (!isAdminConfigured()) return [];
  const { data, error } = await getSupabaseAdmin().from("workspace_members").select("user_id, role").eq("workspace_id", workspaceId).in("role", ["owner", "admin"]);
  if (error) {
    console.error("[two-person] managers", error.message);
    return [];
  }
  return [...new Set((data ?? []).map((m) => m.user_id))];
}

/** The kinds of step this workspace wants a second person for (empty before the database update). */
export async function twoPersonKinds(workspaceId: string): Promise<TwoPersonKind[]> {
  if (!isAdminConfigured()) return [];
  const { data, error } = await getSupabaseAdmin().from("workspace_controls").select("two_person").eq("workspace_id", workspaceId).maybeSingle();
  if (error) {
    if (!isMissingColumn(error) && !isMissingTable(error)) console.error("[two-person] read", error.message);
    return [];
  }
  return readTwoPersonKinds(data?.two_person);
}

export type SecondPerson = { kind: TwoPersonKind; reason: string; others: string[] };

/**
 * Whether this step needs a second person, and who can give it. `others` is empty when nobody else
 * can (the asker is the only owner or admin): the step then falls back to a normal approval.
 */
export async function secondPersonFor(step: { workspaceId: string; toolName: string; input: Record<string, unknown>; askerId: string | null }): Promise<SecondPerson | null> {
  const kind = twoPersonKind(step.toolName, step.input);
  if (!kind) return null;
  if (!(await twoPersonKinds(step.workspaceId)).includes(kind)) return null;
  const others = (await workspaceManagers(step.workspaceId)).filter((id) => id !== step.askerId);
  return { kind, reason: secondPersonReason(kind), others };
}

/** Notes in the audit log that a step needed a second person but nobody else could give it. */
export async function auditNoSecondPerson(step: { workspaceId: string; conversationId: string; toolName: string; kind: TwoPersonKind; askerId: string | null; askerEmail?: string | null }) {
  await audit({
    actorId: step.askerId,
    actorEmail: step.askerEmail ?? null,
    workspaceId: step.workspaceId,
    action: "approval.second_person_unavailable",
    targetType: "conversation",
    targetId: step.conversationId,
    details: { tool: step.toolName, kind: step.kind },
  });
}

/** Tells the other owners and admins (bell and phone) that a step is waiting for their OK. */
export async function notifySecondPerson(step: { workspaceId: string; conversationId: string; stepLabel: string; second: SecondPerson }) {
  await notifyInApp(
    step.second.others.map((userId) => ({
      userId,
      workspaceId: step.workspaceId,
      kind: "warning" as const,
      title: `A second OK is needed: ${step.stepLabel}`.slice(0, 200),
      body: `${step.second.reason}. Someone asked Baba for this and the workspace needs another owner or admin to approve it.`,
      link: `/ask?c=${step.conversationId}`,
    })),
  );
}

/**
 * Before a decision on a stored step: refuses an approval that needs a second person and doesn't
 * have one. `block`: the message for the person (null: they may decide); `kind`: the step's kind when it
 * needs a second person.
 */
export async function secondPersonCheck(input: { toolUseId: string; conversationId: string; workspaceId: string; allow: boolean; deciderId: string; deciderRole: string }): Promise<{ block: string | null; kind: string | null }> {
  if (!input.allow) return { block: null, kind: null };
  const { data, error } = await getSupabaseAdmin()
    .from("tool_approvals")
    .select("second_person, requested_by")
    .eq("tool_use_id", input.toolUseId)
    .eq("conversation_id", input.conversationId)
    .eq("workspace_id", input.workspaceId)
    .eq("status", "pending")
    .maybeSingle();
  // Before the database update no step needs a second person
  if (error || !data?.second_person) return { block: null, kind: null };
  return { block: canDecideSecond({ allow: true, requestedBy: data.requested_by, deciderId: input.deciderId, deciderRole: input.deciderRole }), kind: data.second_person };
}
