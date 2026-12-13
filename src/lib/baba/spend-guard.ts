import "server-only";
import { routes } from "@/config/routes";
import type { AppContext } from "@/lib/data/context";
import { allRows } from "@/lib/data/all-rows";
import { sendEmail } from "@/lib/email/mailer";
import { spendGuardEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { notifyInApp } from "@/lib/platform/account";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { guardMessage, parseGuardSetting, spendGuardCheck, type GuardCheck, type GuardSetting } from "./spend-guard-core";

/**
 * The spending guard (supabase/migrations/20270121090000_spend_guards.sql): checked before every
 * chat message, workflow run and custom agent, with the monthly limits (monthlyLimitReached). Until
 * its database update has been run, the guard stays off.
 */

export type GuardStatus = { ready: boolean; setting: GuardSetting; resumedAt: string | null; check: GuardCheck | null };

const WEEK = 7 * 86_400_000;
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

type GuardRow = { hourly_usd: number | null; resumed_at: string | null; tripped_at: string | null };

async function readRow(workspaceId: string): Promise<{ ready: boolean; row: GuardRow | null }> {
  if (!isAdminConfigured()) return { ready: false, row: null };
  const { data, error } = await getSupabaseAdmin().from("spend_guards").select("hourly_usd, resumed_at, tripped_at").eq("workspace_id", workspaceId).maybeSingle();
  if (error) {
    if (isMissingTable(error)) warnMissingUpdateOnce("Spending guard", "spend_guards");
    else console.error("[spend guard] read", error.message);
    return { ready: false, row: null };
  }
  return { ready: true, row: data ? { ...data, hourly_usd: data.hourly_usd === null ? null : Number(data.hourly_usd) } : null };
}

async function weekOfTasks(workspaceId: string, now: number) {
  return allRows((a, b) =>
    getSupabaseAdmin()
      .from("tasks")
      .select("started_at, cost_cents")
      .eq("workspace_id", workspaceId)
      .gte("started_at", new Date(now - WEEK).toISOString())
      .order("id")
      .range(a, b),
  );
}

/** The guard's setting and where the workspace stands now (Settings → AI & spending). */
export async function guardStatus(workspaceId: string, now = Date.now()): Promise<GuardStatus> {
  const { ready, row } = await readRow(workspaceId);
  if (!ready) return { ready, setting: null, resumedAt: null, check: null };
  const setting = row?.hourly_usd ?? null;
  const check = spendGuardCheck({ tasks: await weekOfTasks(workspaceId, now), now, resumedAt: row?.resumed_at ?? null, setting });
  return { ready, setting, resumedAt: row?.resumed_at ?? null, check };
}

/**
 * Returns a 402 Response while the guard has paused the workspace (and tells its owners, admins
 * and platform administrators once per pause); null when work may go ahead. Never throws.
 */
export async function spendGuardBlock(ctx: Pick<AppContext, "workspace">, now = Date.now()): Promise<Response | null> {
  try {
    const { ready, row } = await readRow(ctx.workspace.id);
    if (!ready || row?.hourly_usd === 0) return null;
    const check = spendGuardCheck({ tasks: await weekOfTasks(ctx.workspace.id, now), now, resumedAt: row?.resumed_at ?? null, setting: row?.hourly_usd ?? null });
    if (!check.tripped) return null;
    await tellOnce(ctx.workspace, row, check, now);
    return Response.json({ error: guardMessage(check), spendGuard: true }, { status: 402 });
  } catch (error) {
    // The monthly limits still apply; a broken guard mustn't stop all work
    console.error("[spend guard] check failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

async function tellOnce(workspace: { id: string; name: string }, row: GuardRow | null, check: GuardCheck, now: number) {
  const db = getSupabaseAdmin();
  const nowIso = new Date(now).toISOString();
  // One message per pause: not again while this pause lasts (an hour, or until Resume)
  const quietSince = new Date(Math.max(now - 3_600_000, row?.resumed_at ? Date.parse(row.resumed_at) : 0)).toISOString();
  if (row?.tripped_at && Date.parse(row.tripped_at) >= Date.parse(quietSince)) return;
  if (!row) await db.from("spend_guards").upsert({ workspace_id: workspace.id }, { onConflict: "workspace_id", ignoreDuplicates: true });
  const { data: claimed } = await db
    .from("spend_guards")
    .update({ tripped_at: nowIso })
    .eq("workspace_id", workspace.id)
    .or(`tripped_at.is.null,tripped_at.lt.${quietSince}`)
    .select("workspace_id");
  if (!claimed?.length) return;

  const [{ data: managers }, { data: admins }] = await Promise.all([
    db.from("workspace_members").select("user_id").eq("workspace_id", workspace.id).in("role", ["owner", "admin"]),
    db.from("platform_accounts").select("user_id").eq("is_admin", true).eq("status", "approved"),
  ]);
  const managerIds = (managers ?? []).map((m) => m.user_id);
  const body = `${workspace.name}: ${money(check.lastHourCents)} in the last hour (guard ${money(check.limitCents ?? 0)} an hour). New work is paused.`;
  await notifyInApp([
    ...managerIds.map((userId) => ({ userId, workspaceId: workspace.id, kind: "danger" as const, title: "Spending guard paused Baba", body, link: `${routes.settings}?tab=ai` })),
    // Platform administrators get a bell notice (no email) for any workspace
    ...(admins ?? [])
      .filter((a) => !managerIds.includes(a.user_id))
      .map((a) => ({ userId: a.user_id, workspaceId: null, kind: "warning" as const, title: "A workspace hit its spending guard", body, link: "/admin/usage" })),
  ]);
  const { data: people } = managerIds.length ? await db.from("profiles").select("email").in("id", managerIds) : { data: [] };
  await Promise.all(
    (people ?? [])
      .filter((p) => p.email)
      .map((p) =>
        sendEmail(spendGuardEmail({ to: p.email!, workspaceName: workspace.name, spent: money(check.lastHourCents), limit: money(check.limitCents ?? 0), url: `${serverOrigin()}${routes.settings}?tab=ai` })),
      ),
  );
}

/** Resume: spending before now no longer counts towards the guard. */
export async function resumeGuard(workspaceId: string, userId: string) {
  const now = new Date().toISOString();
  const { error } = await getSupabaseAdmin()
    .from("spend_guards")
    .upsert({ workspace_id: workspaceId, resumed_at: now, resumed_by: userId, updated_at: now, updated_by: userId }, { onConflict: "workspace_id" });
  if (error) return isMissingTable(error) ? "Run the database update 20270121090000_spend_guards.sql first (Admin → System health)." : "Couldn't resume. Please try again.";
  return null;
}

/** Saves the guard: null automatic, 0 off, or dollars an hour. Returns an error message, or null. */
export async function saveGuard(workspaceId: string, userId: string, value: unknown) {
  const parsed = parseGuardSetting(value);
  if (!parsed.ok) return parsed.error;
  const { error } = await getSupabaseAdmin()
    .from("spend_guards")
    .upsert({ workspace_id: workspaceId, hourly_usd: parsed.value, updated_at: new Date().toISOString(), updated_by: userId }, { onConflict: "workspace_id" });
  if (error) return isMissingTable(error) ? "Run the database update 20270121090000_spend_guards.sql first (Admin → System health)." : "Couldn't save. Please try again.";
  return null;
}
