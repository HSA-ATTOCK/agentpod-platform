import "server-only";
import type { AppContext } from "@/lib/data/context";
import { audit, notifyInApp } from "@/lib/platform/account";
import { isMissingTable } from "@/lib/platform/db-updates";
import { platformLimits, stricter } from "@/lib/platform/limits";
import { maintenanceOn } from "@/lib/platform/maintenance";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { isProductionConfigured, publishProduction } from "./production";
import { cleanTarget, MAX_PENDING_PER_SITE, parseRunAt, scheduledUpdatesText, scheduleNotice, targetText, whenText, type ScheduledUpdate, type ScheduleStatus, type ScheduleTarget } from "./schedule-update";
import { restoreSiteVersion } from "./sites";

/**
 * Scheduled website changes (see schedule-update.ts): owners and admins set them from the website
 * page or through Baba (site_schedule_update, after approval); the minute check (in-app scheduler
 * and /api/cron/workflows) runs the due ones as the person who set them.
 */

export const SCHEDULE_NOT_SET_UP = "Scheduled website changes need a database update first: run supabase/migrations/20270119090000_automation_extras.sql in the Supabase SQL editor.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A change still "happening now" after this long was cut off (the server restarted). */
const STUCK_MS = 30 * 60_000;

export class ScheduleError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const manager = (ctx: AppContext) => ctx.workspace.role === "owner" || ctx.workspace.role === "admin";

function admin() {
  if (!isAdminConfigured()) throw new ScheduleError("Scheduled website changes aren't set up on this server yet (the server's SUPABASE_SECRET_KEY is missing).", 503);
  return getSupabaseAdmin();
}

function rethrow(error: { code?: string; message?: string } | null) {
  if (!error) return;
  if (isMissingTable(error)) throw new ScheduleError(SCHEDULE_NOT_SET_UP, 503);
  throw new ScheduleError("That didn't work. Please try again.", 500);
}

type Row = { id: string; site_id: string; version: number; target: string; run_at: string; status: string; error: string | null; done_at: string | null };
const COLUMNS = "id, site_id, version, target, run_at, status, error, done_at";
const toUpdate = (r: Row, names: Map<string, string>): ScheduledUpdate => ({
  id: r.id,
  siteId: r.site_id,
  siteName: names.get(r.site_id) ?? "Website",
  version: r.version,
  target: r.target === "live" ? "live" : "preview",
  runAt: r.run_at,
  status: r.status as ScheduleStatus,
  error: r.error,
  doneAt: r.done_at,
});

/** The websites' names, read in one go (this workspace's websites only when workspaceId is given). */
async function siteNames(siteIds: string[], workspaceId?: string) {
  const ids = [...new Set(siteIds)];
  if (!ids.length) return new Map<string, string>();
  let query = getSupabaseAdmin().from("sites").select("id, name").in("id", ids);
  if (workspaceId) query = query.eq("workspace_id", workspaceId);
  const { data } = await query;
  return new Map((data ?? []).map((s) => [s.id, s.name]));
}

export type ScheduleInput = { siteId: string; version: unknown; target?: unknown; runAt: unknown; note?: unknown };

/** Sets a change for later. Owners and admins only (the same people who can restore or publish now). */
export async function scheduleSiteUpdate(ctx: AppContext, input: ScheduleInput, now = new Date()): Promise<ScheduledUpdate> {
  if (!manager(ctx)) throw new ScheduleError("Only workspace owners and admins can schedule website changes.", 403);
  if (!UUID.test(input.siteId)) throw new ScheduleError("Website not found.", 404);
  const target = cleanTarget(input.target);
  if (!target) throw new ScheduleError('Choose where the change goes: "preview" (the preview link) or "live" (the live website).');
  const version = Number(input.version);
  if (!Number.isInteger(version) || version < 1) throw new ScheduleError("Choose a version number (see the website's versions).");
  const when = parseRunAt(input.runAt, now);
  if (!when.ok) throw new ScheduleError(when.error);
  if (target === "live" && !isProductionConfigured()) throw new ScheduleError("Publishing to a live address isn't set up on this server, so only preview changes can be scheduled.", 409);

  const db = admin();
  const { data: site } = await db.from("sites").select("id, name, status").eq("id", input.siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!site) throw new ScheduleError("Website not found.", 404);
  if (site.status === "disabled") throw new ScheduleError("This website is switched off. Switch it back on first.", 409);
  const { data: v } = await db.from("site_versions").select("version").eq("site_id", site.id).eq("version", version).maybeSingle();
  if (!v) throw new ScheduleError(`"${site.name}" has no version ${version}.`, 404);
  const { count, error: countError } = await db.from("site_scheduled_updates").select("id", { count: "exact", head: true }).eq("site_id", site.id).eq("status", "pending");
  rethrow(countError);
  if ((count ?? 0) >= MAX_PENDING_PER_SITE) throw new ScheduleError(`This website already has ${MAX_PENDING_PER_SITE} changes waiting. Cancel one first.`, 409);

  const note = typeof input.note === "string" ? input.note.trim().slice(0, 300) || null : null;
  const { data, error } = await db
    .from("site_scheduled_updates")
    .insert({ workspace_id: ctx.workspace.id, site_id: site.id, version, target, run_at: when.at.toISOString(), status: "pending", note, created_by: ctx.user.id })
    .select(COLUMNS)
    .single();
  rethrow(error);
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "site.update_scheduled",
    targetType: "site",
    targetId: site.id,
    details: { version, target, run_at: when.at.toISOString() },
  });
  return toUpdate(data as unknown as Row, new Map([[site.id, site.name]]));
}

/** One website's scheduled changes (siteId) or the whole workspace's, newest 50. Everyone in the workspace can read them. */
export async function listScheduledUpdates(ctx: AppContext, siteId = ""): Promise<ScheduledUpdate[]> {
  if (siteId && !UUID.test(siteId)) throw new ScheduleError("Website not found.", 404);
  let query = admin().from("site_scheduled_updates").select(COLUMNS).eq("workspace_id", ctx.workspace.id);
  if (siteId) query = query.eq("site_id", siteId);
  const { data, error } = await query.order("run_at", { ascending: false }).limit(50);
  rethrow(error);
  const rows = (data ?? []) as unknown as Row[];
  const names = await siteNames(rows.map((r) => r.site_id), ctx.workspace.id);
  return rows.map((r) => toUpdate(r, names));
}

/** Stops a waiting change. Owners and admins only. */
export async function cancelScheduledUpdate(ctx: AppContext, id: string) {
  if (!manager(ctx)) throw new ScheduleError("Only workspace owners and admins can cancel scheduled website changes.", 403);
  if (!UUID.test(id)) throw new ScheduleError("Scheduled change not found.", 404);
  const db = admin();
  const { data, error } = await db.from("site_scheduled_updates").update({ status: "cancelled", done_at: new Date().toISOString() }).eq("id", id).eq("workspace_id", ctx.workspace.id).eq("status", "pending").select(COLUMNS);
  rethrow(error);
  if (!data?.length) {
    const { data: row } = await db.from("site_scheduled_updates").select("status").eq("id", id).eq("workspace_id", ctx.workspace.id).maybeSingle();
    throw new ScheduleError(row ? "That change has already run or been cancelled." : "Scheduled change not found.", row ? 409 : 404);
  }
  const row = data[0] as unknown as Row;
  const u = toUpdate(row, await siteNames([row.site_id], ctx.workspace.id));
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "site.update_cancelled", targetType: "site", targetId: u.siteId, details: { id, version: u.version, target: u.target } });
  return u;
}

/** The site_schedule_update tool (after approval). */
export async function scheduleForBaba(ctx: AppContext, input: Record<string, unknown>) {
  const u = await scheduleSiteUpdate(ctx, { siteId: String(input.site_id ?? "").trim(), version: input.version, target: input.target, runAt: input.run_at, note: input.note });
  return `Scheduled (id ${u.id}): "${u.siteName}" version ${u.version} goes on ${targetText(u.target)} on ${whenText(new Date(u.runAt))}. Everyone who manages the workspace gets a notice when it has run. It can be cancelled on the website page or with site_scheduled_updates.`;
}

/** The site_scheduled_updates tool: list, or cancel one (cancelling only stops a change, so no approval). */
export async function scheduledUpdatesForBaba(ctx: AppContext, input: Record<string, unknown>) {
  if (input.cancel_id) {
    const u = await cancelScheduledUpdate(ctx, String(input.cancel_id).trim());
    return `Cancelled: "${u.siteName}" version ${u.version} won't go on ${targetText(u.target)}.`;
  }
  return scheduledUpdatesText(await listScheduledUpdates(ctx, String(input.site_id ?? "").trim()));
}

// ---------------------------------------------------------------------------
// The minute check
// ---------------------------------------------------------------------------

/** The person who set the change, while they are still an approved owner or admin of the workspace. */
async function actAs(workspaceId: string, userId: string | null): Promise<AppContext | null> {
  if (!userId) return null;
  const db = getSupabaseAdmin();
  const [{ data: member }, { data: account }, { data: profile }, { data: ws }] = await Promise.all([
    db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle(),
    db.from("platform_accounts").select("status").eq("user_id", userId).maybeSingle(),
    db.from("profiles").select("id, email, full_name").eq("id", userId).maybeSingle(),
    db.from("workspaces").select("id, name, slug, task_cap_usd, monthly_limit_usd, logo_url").eq("id", workspaceId).maybeSingle(),
  ]);
  if (!member || (member.role !== "owner" && member.role !== "admin") || account?.status !== "approved" || !profile || !ws) return null;
  const limits = await platformLimits(db, ws.id);
  return {
    supabase: db as unknown as AppContext["supabase"],
    user: { id: profile.id, fullName: profile.full_name || profile.email, email: profile.email },
    workspace: {
      id: ws.id,
      name: ws.name,
      slug: ws.slug,
      role: member.role,
      taskCapUsd: stricter(Number(ws.task_cap_usd), limits.taskCapUsd),
      monthlyLimitUsd: stricter(Number(ws.monthly_limit_usd), limits.monthlyLimitUsd),
      logoUrl: ws.logo_url,
      dailyLimitUsd: limits.dailyLimitUsd,
      limits,
    },
    workspaces: [],
    isPlatformAdmin: false,
  } as AppContext;
}

async function applyChange(ctx: AppContext, u: ScheduledUpdate) {
  const { data: site } = await getSupabaseAdmin().from("sites").select("status").eq("id", u.siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!site) throw new Error("The website was deleted.");
  if (site.status === "disabled") throw new Error("The website is switched off.");
  if (u.target === "live") await publishProduction(ctx, u.siteId, u.version);
  else await restoreSiteVersion(ctx, u.siteId, u.version);
}

async function tell(workspaceId: string, createdBy: string | null, u: ScheduledUpdate, error: string | null) {
  const { data: managers } = await getSupabaseAdmin().from("workspace_members").select("user_id").eq("workspace_id", workspaceId).in("role", ["owner", "admin"]);
  const people = new Set((managers ?? []).map((m) => m.user_id));
  if (createdBy) people.add(createdBy);
  const note = scheduleNotice(u, error);
  await notifyInApp([...people].map((userId) => ({ userId, workspaceId, kind: error ? ("danger" as const) : ("success" as const), title: note.title, body: note.body, link: `/sites/${u.siteId}#scheduled-changes` }))).catch(() => {});
}

/** Runs the changes that are due (oldest first). Each is claimed first, so two servers never run the same one. */
export async function runDueSiteUpdates(now = new Date()) {
  const summary = { ran: 0, failed: 0 };
  if (!isAdminConfigured() || (await maintenanceOn())) return summary;
  const db = getSupabaseAdmin();

  // Cut off part-way earlier (the server restarted): say so instead of leaving them "happening now"
  const { data: stuck } = await db
    .from("site_scheduled_updates")
    .update({ status: "failed", done_at: now.toISOString(), error: "Stopped part-way (the server restarted). Check the website and schedule it again if needed." })
    .eq("status", "running")
    .lt("started_at", new Date(now.getTime() - STUCK_MS).toISOString())
    .select(`workspace_id, created_by, ${COLUMNS}`);
  const stuckRows = (stuck ?? []) as unknown as (Row & { workspace_id: string; created_by: string | null })[];
  const stuckNames = await siteNames(stuckRows.map((r) => r.site_id));
  for (const r of stuckRows) await tell(r.workspace_id, r.created_by, toUpdate(r, stuckNames), r.error);

  const { data: due, error } = await db.from("site_scheduled_updates").select("id").eq("status", "pending").lte("run_at", now.toISOString()).order("run_at").limit(20);
  if (error) {
    if (!isMissingTable(error)) console.error("[sites/schedule] check failed:", error.message);
    return summary;
  }
  for (const { id } of due ?? []) {
    const { data: claimed } = await db
      .from("site_scheduled_updates")
      .update({ status: "running", started_at: new Date().toISOString() })
      .eq("id", id)
      .eq("status", "pending")
      .select(`workspace_id, created_by, ${COLUMNS}`);
    const row = claimed?.[0] as unknown as (Row & { workspace_id: string; created_by: string | null }) | undefined;
    if (!row) continue;
    const u = toUpdate(row, await siteNames([row.site_id], row.workspace_id));
    let problem: string | null = null;
    try {
      const ctx = await actAs(row.workspace_id, row.created_by);
      if (!ctx) problem = "The person who scheduled it is no longer an owner or admin of this workspace.";
      else await applyChange(ctx, u);
    } catch (err) {
      problem = (err instanceof Error ? err.message : "Unknown problem.").slice(0, 400);
    }
    await db
      .from("site_scheduled_updates")
      .update({ status: problem ? "failed" : "done", done_at: new Date().toISOString(), error: problem })
      .eq("id", id);
    if (problem) summary.failed++;
    else summary.ran++;
    await tell(row.workspace_id, row.created_by, { ...u, status: problem ? "failed" : "done", error: problem }, problem);
  }
  return summary;
}

export type { ScheduleTarget };
