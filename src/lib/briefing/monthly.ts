import "server-only";
import { routes } from "@/config/routes";
import { allRows } from "@/lib/data/all-rows";
import { sendEmail } from "@/lib/email/mailer";
import { monthlyReportEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { maintenanceOn } from "@/lib/platform/maintenance";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { approvedTimeZones } from "./briefing";
import { summarizeMonth } from "./monthly-summary";
import { localNow, monthRange, previousMonth, reportDueMonth, safeTimeZone } from "./time";

/**
 * The monthly "what Baba did" report: an email on the 1st of each month (08:00 in the person's
 * own time zone) about the month before in one workspace. Switched on per person in
 * Settings → Notifications (off by default). No AI involved, so it costs nothing.
 */

export async function buildMonthlyReport(workspaceId: string, workspaceName: string, tz: string, month: string) {
  const db = getSupabaseAdmin();
  const { start, end } = monthRange(tz, month);
  const from = new Date(start).toISOString();
  const to = new Date(end).toISOString();
  const before = monthRange(tz, previousMonth(month));
  const count = (query: PromiseLike<{ count: number | null }>) => Promise.resolve(query).then((r) => r.count ?? 0);

  const [tasks, previous, approvals, formReplies, filesMade, sitesPublished, deploys] = await Promise.all([
    allRows((a, b) =>
      db
        .from("tasks")
        .select("status, cost_cents, workflow_id, request, finished_at, agents")
        .eq("workspace_id", workspaceId)
        .gte("started_at", from)
        .lt("started_at", to)
        .order("id")
        .range(a, b),
    ),
    allRows((a, b) =>
      db
        .from("tasks")
        .select("cost_cents")
        .eq("workspace_id", workspaceId)
        .gte("started_at", new Date(before.start).toISOString())
        .lt("started_at", from)
        .order("id")
        .range(a, b),
    ),
    count(db.from("tool_approvals").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "approved").gte("decided_at", from).lt("decided_at", to)),
    count(db.from("site_form_submissions").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).gte("created_at", from).lt("created_at", to)),
    count(db.from("files").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).gte("created_at", from).lt("created_at", to)),
    count(db.from("sites").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).gte("published_at", from).lt("published_at", to)),
    count(db.from("vercel_deploys").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "ready").gte("created_at", from).lt("created_at", to)),
  ]);

  return summarizeMonth({
    workspaceName,
    month,
    tasks,
    previous: { tasks: previous.length, cents: previous.reduce((sum, t) => sum + (t.cost_cents ?? 0), 0) },
    approvals,
    formReplies,
    filesMade,
    sitesPublished,
    deploys,
  });
}

/** Builds and emails one person's report for one workspace (last month, unless a month is given). */
export async function sendMonthlyReport(userId: string, workspaceId: string, month?: string) {
  const db = getSupabaseAdmin();
  const [{ data: profile }, { data: member }, { data: workspace }] = await Promise.all([
    db.from("profiles").select("email, timezone").eq("id", userId).maybeSingle(),
    db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle(),
    db.from("workspaces").select("name").eq("id", workspaceId).maybeSingle(),
  ]);
  // Viewers don't get it: it shows what the workspace spends
  if (!profile?.email || !member || member.role === "viewer" || !workspace) return { sent: false };
  const tz = safeTimeZone(profile.timezone);
  const report = await buildMonthlyReport(workspaceId, workspace.name, tz, month ?? previousMonth(localNow(tz).date));
  const sent = await sendEmail(
    monthlyReportEmail({ to: profile.email, heading: report.heading, preheader: report.summary, sections: report.sections, url: `${serverOrigin()}${routes.activity}` }),
  );
  return { sent };
}

// The database doesn't have the table until its migration is run (deploys don't run migrations)
const isMissingTable = (error: unknown) => error instanceof Error && /monthly_reports/.test(error.message) && /schema cache|does not exist/i.test(error.message);
let warnedMissingTable = false;

/**
 * Sends the monthly reports that are due (the 1st from 08:00 in each person's time zone; a missed
 * 1st still goes on the 2nd or 3rd). Each one is claimed first, so it goes out once even with
 * several servers.
 */
export async function runDueMonthlyReports() {
  // Maintenance mode: wait; they go out once it's off (until the 3rd)
  if (!isAdminConfigured() || (await maintenanceOn())) return { sent: 0 };
  const db = getSupabaseAdmin();
  const rows = await allRows((from, to) =>
    db.from("monthly_reports").select("user_id, workspace_id, last_month").eq("enabled", true).order("user_id").order("workspace_id").range(from, to),
  ).catch((error: unknown) => {
    if (!isMissingTable(error)) throw error;
    // Not set up yet: nobody can have switched it on, so there's nothing to send. Said once per
    // server (it runs every 5 minutes), not on every check.
    if (!warnedMissingTable) {
      warnedMissingTable = true;
      console.warn("[monthly report] Monthly reports are off: the database has no monthly_reports table. Run supabase/migrations/20270108090000_monthly_reports.sql in the Supabase SQL editor.");
    }
    return [];
  });
  if (!rows.length) return { sent: 0 };
  const zones = await approvedTimeZones(db, rows.map((r) => r.user_id));
  let sent = 0;
  for (const row of rows) {
    // Suspended, rejected or not-yet-approved accounts get no emails
    const zone = zones.get(row.user_id);
    if (!zone) continue;
    const month = reportDueMonth(zone, row.last_month);
    if (!month) continue;
    const { data: claimed } = await db
      .from("monthly_reports")
      .update({ last_month: month })
      .eq("user_id", row.user_id)
      .eq("workspace_id", row.workspace_id)
      .eq("enabled", true)
      .or(`last_month.is.null,last_month.neq.${month}`)
      .select("user_id");
    if (!claimed?.length) continue;
    try {
      if ((await sendMonthlyReport(row.user_id, row.workspace_id, month)).sent) sent++;
    } catch (error) {
      console.error("[monthly report] send failed:", error instanceof Error ? error.message : error);
    }
  }
  return { sent };
}
