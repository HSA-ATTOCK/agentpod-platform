import "server-only";
import { allRows } from "@/lib/data/all-rows";
import { sendEmail } from "@/lib/email/mailer";
import { adminWeeklyEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { approvedTimeZones } from "@/lib/briefing/briefing";
import { digestDueWeek, localNow, safeTimeZone } from "@/lib/briefing/time";
import { maintenanceOn } from "@/lib/platform/maintenance";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { insightsDb } from "@/lib/insights/db";
import { summarizeAdminWeek, type AdminWeek, type AdminWeekError } from "./admin-weekly-summary";

/**
 * The weekly admin report: every Monday from 08:00 (each platform administrator's own time zone),
 * one email with last week's errors, stuck chats, AI spending and new people. On for every
 * platform administrator unless they turn it off in Admin → System health. No AI involved.
 */

const DAY = 86_400_000;

/** Counts rows; 0 when the table isn't there yet (its database update hasn't been run). */
async function count(query: PromiseLike<{ count: number | null; error: unknown }>) {
  const { count: n, error } = await query;
  if (error && !isMissingTable(error)) console.error("[admin report] count failed:", (error as { message?: string }).message ?? error);
  return n ?? 0;
}

async function stuckChatCount() {
  try {
    const { listStuckChats } = await import("./stuck-chats");
    return (await listStuckChats()).stuck.length;
  } catch (error) {
    console.error("[admin report] stuck-chat check failed:", error instanceof Error ? error.message : error);
    return 0;
  }
}

/** The report for the seven days before `now`. */
export async function buildAdminWeek(weekOf: string, now = Date.now()): Promise<AdminWeek> {
  const db = getSupabaseAdmin();
  const since = new Date(now - 7 * DAY).toISOString();
  const before = new Date(now - 14 * DAY).toISOString();
  const [errors, openErrors, stuckChats, tasks, previous, newAccounts, pendingAccounts, pendingWorkspaces, waitlistNew] = await Promise.all([
    insightsDb()
      .from("error_events")
      .select("fingerprint, source, message, count, first_seen, last_seen, resolved_at")
      .gte("last_seen", since)
      .order("count", { ascending: false })
      .limit(500)
      .then(({ data }) => (data ?? []) as AdminWeekError[]),
    insightsDb()
      .from("error_events")
      .select("fingerprint")
      .is("resolved_at", null)
      .limit(10_000)
      .then(({ data }) => data?.length ?? 0),
    stuckChatCount(),
    allRows((a, b) => db.from("tasks").select("status, cost_cents, workspace_id").gte("started_at", since).order("id").range(a, b)),
    allRows((a, b) => db.from("tasks").select("cost_cents").gte("started_at", before).lt("started_at", since).order("id").range(a, b)),
    count(db.from("platform_accounts").select("user_id", { count: "exact", head: true }).gte("created_at", since)),
    count(db.from("platform_accounts").select("user_id", { count: "exact", head: true }).eq("status", "pending_approval")),
    count(db.from("workspace_requests").select("id", { count: "exact", head: true }).eq("status", "pending")),
    count(db.from("waitlist_entries").select("id", { count: "exact", head: true }).gte("created_at", since)),
  ]);
  const ids = [...new Set(tasks.map((t) => t.workspace_id))];
  const workspaceNames: Record<string, string> = {};
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from("workspaces").select("id, name").in("id", ids.slice(i, i + 200));
    for (const w of data ?? []) workspaceNames[w.id] = w.name;
  }
  return summarizeAdminWeek({
    weekOf,
    since,
    origin: serverOrigin(),
    errors,
    openErrors,
    stuckChats,
    tasks,
    previousCents: previous.reduce((sum, t) => sum + (t.cost_cents ?? 0), 0),
    workspaceNames,
    newAccounts,
    pendingAccounts,
    pendingWorkspaces,
    waitlistNew,
  });
}

/** Builds and emails the report to one platform administrator. */
export async function sendAdminWeekly(userId: string, weekOf?: string) {
  const db = getSupabaseAdmin();
  const [{ data: profile }, { data: account }] = await Promise.all([
    db.from("profiles").select("email, timezone").eq("id", userId).maybeSingle(),
    db.from("platform_accounts").select("is_admin, status").eq("user_id", userId).maybeSingle(),
  ]);
  if (!profile?.email || !account?.is_admin || account.status !== "approved") return { sent: false };
  const week = await buildAdminWeek(weekOf ?? localNow(safeTimeZone(profile.timezone)).date);
  const sent = await sendEmail(
    adminWeeklyEmail({ to: profile.email, heading: week.heading, preheader: week.summary, sections: week.sections, url: `${serverOrigin()}/admin` }),
  );
  return { sent };
}

/** Admin → System health: whether this administrator gets the report (on unless turned off). */
export async function adminReportSetting(userId: string): Promise<{ enabled: boolean; lastSentOn: string | null; ready: boolean }> {
  const { data, error } = await getSupabaseAdmin().from("admin_weekly_reports").select("enabled, last_sent_on").eq("user_id", userId).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return { enabled: true, lastSentOn: null, ready: false };
    throw new Error(error.message);
  }
  return { enabled: data?.enabled ?? true, lastSentOn: data?.last_sent_on ?? null, ready: true };
}

export async function setAdminReport(userId: string, enabled: boolean) {
  const { error } = await getSupabaseAdmin()
    .from("admin_weekly_reports")
    .upsert({ user_id: userId, enabled, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) {
    if (isMissingTable(error)) throw new Error("Run the database update 20270120090000_admin_weekly_reports.sql first (Admin → System health lists it).");
    throw new Error(error.message);
  }
}

/**
 * Sends the reports that are due (Monday from 08:00 in each administrator's time zone, once a
 * week). Each one is claimed first, so it goes out once even with several servers.
 */
export async function runDueAdminReports(now = new Date()) {
  if (!isAdminConfigured() || (await maintenanceOn())) return { sent: 0 };
  const db = getSupabaseAdmin();
  const admins = await allRows((a, b) => db.from("platform_accounts").select("user_id").eq("is_admin", true).eq("status", "approved").order("user_id").range(a, b));
  if (!admins.length) return { sent: 0 };
  const ids = admins.map((a) => a.user_id);
  const { data: settings, error } = await db.from("admin_weekly_reports").select("user_id, enabled, last_sent_on").in("user_id", ids);
  if (error) {
    // Its database update hasn't been run yet: wait for it (one warning, not an error every 5 minutes)
    if (!isMissingTable(error)) throw new Error(error.message);
    warnMissingUpdateOnce("Weekly admin report", "admin_weekly_reports");
    return { sent: 0 };
  }
  const byUser = new Map((settings ?? []).map((s) => [s.user_id, s]));
  const zones = await approvedTimeZones(db, ids);
  let sent = 0;
  for (const id of ids) {
    const zone = zones.get(id);
    const row = byUser.get(id);
    if (!zone || row?.enabled === false) continue;
    const week = digestDueWeek(zone, row?.last_sent_on ?? null, now);
    if (!week) continue;
    // Make sure there's a row to claim, then claim this week (only one server wins)
    if (!row) await db.from("admin_weekly_reports").upsert({ user_id: id }, { onConflict: "user_id", ignoreDuplicates: true });
    const { data: claimed } = await db
      .from("admin_weekly_reports")
      .update({ last_sent_on: week, updated_at: new Date().toISOString() })
      .eq("user_id", id)
      .eq("enabled", true)
      .or(`last_sent_on.is.null,last_sent_on.neq.${week}`)
      .select("user_id");
    if (!claimed?.length) continue;
    try {
      if ((await sendAdminWeekly(id, week)).sent) sent++;
    } catch (err) {
      console.error("[admin report] send failed:", err instanceof Error ? err.message : err);
    }
  }
  return { sent };
}
