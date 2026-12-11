import "server-only";
import { routes } from "@/config/routes";
import { allRows } from "@/lib/data/all-rows";
import { sendEmail } from "@/lib/email/mailer";
import { weeklyDigestEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { maintenanceOn } from "@/lib/platform/maintenance";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { approvedTimeZones } from "./briefing";
import { digestDueWeek } from "./time";

/**
 * The weekly digest: an email every Monday morning (the person's own time zone) with the last
 * seven days in a workspace: tasks finished and failed, what they cost, workflow runs, and what's
 * still waiting for an OK. Switched on per person in Settings → Notifications (off by default).
 * No AI involved, so it costs nothing.
 */

export type DigestSection = { title: string; lines: string[] };
export type Digest = { heading: string; sections: DigestSection[]; summary: string };

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (text: string, max = 80) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

export async function buildDigest(workspaceId: string, workspaceName: string): Promise<Digest> {
  const db = getSupabaseAdmin();
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [tasks, tools, waitingTasks, forms] = await Promise.all([
    allRows((from, to) =>
      db
        .from("tasks")
        .select("id, status, cost_cents, workflow_id, request, finished_at")
        .eq("workspace_id", workspaceId)
        .gte("started_at", since)
        .order("id")
        .range(from, to),
    ),
    db.from("tool_approvals").select("conversation_id").eq("workspace_id", workspaceId).eq("status", "pending").limit(500),
    db.from("tasks").select("conversation_id").eq("workspace_id", workspaceId).eq("status", "needs_approval").limit(500),
    db.from("site_form_submissions").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).gte("created_at", since),
  ]);

  const done = tasks.filter((t) => t.status === "succeeded");
  const failed = tasks.filter((t) => t.status === "failed");
  const cents = tasks.reduce((sum, t) => sum + (t.cost_cents ?? 0), 0);
  const workflowRuns = tasks.filter((t) => t.workflow_id).length;
  const waiting = new Set([...(tools.data ?? []), ...(waitingTasks.data ?? [])].map((r) => r.conversation_id).filter(Boolean)).size;

  const overview: string[] = tasks.length
    ? [
        `${plural(tasks.length, "task")} this week: ${done.length} finished${failed.length ? `, ${failed.length} failed` : ""}.`,
        `Spent ${money(cents)} on Baba's work.`,
      ]
    : ["No tasks this week. Ask Baba for something on Monday morning?"];
  if (workflowRuns) overview.push(`${plural(workflowRuns, "workflow run")} on schedule or by trigger.`);
  if (forms.count) overview.push(`${plural(forms.count, "new form reply", "new form replies")} on your websites.`);

  const sections: DigestSection[] = [{ title: "Your week", lines: overview }];
  if (waiting) sections.push({ title: "Waiting for you", lines: [`${plural(waiting, "chat")} ${waiting === 1 ? "is" : "are"} waiting for your OK.`] });
  if (done.length) {
    const recent = [...done].sort((a, b) => (b.finished_at ?? "").localeCompare(a.finished_at ?? "")).slice(0, 5);
    sections.push({ title: "Recently finished", lines: recent.map((t) => clip(t.request)) });
  }
  if (failed.length) sections.push({ title: "Didn't finish", lines: failed.slice(0, 3).map((t) => clip(t.request)) });

  return {
    heading: `Your week in ${workspaceName}`,
    sections,
    summary: overview[0],
  };
}

/** Builds and emails one person's digest for one workspace. */
export async function sendDigest(userId: string, workspaceId: string) {
  const db = getSupabaseAdmin();
  const [{ data: profile }, { data: member }, { data: workspace }] = await Promise.all([
    db.from("profiles").select("email").eq("id", userId).maybeSingle(),
    db.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle(),
    db.from("workspaces").select("name").eq("id", workspaceId).maybeSingle(),
  ]);
  // Viewers don't get it: it shows what the workspace spends
  if (!profile?.email || !member || member.role === "viewer" || !workspace) return { sent: false };
  const digest = await buildDigest(workspaceId, workspace.name);
  const sent = await sendEmail(
    weeklyDigestEmail({ to: profile.email, heading: digest.heading, preheader: digest.summary, sections: digest.sections, url: `${serverOrigin()}${routes.activity}` }),
  );
  return { sent };
}

/**
 * Sends the digests that are due (Monday from 08:00 in each person's time zone, once a week).
 * Each one is claimed first, so it goes out once even with several servers.
 */
export async function runDueDigests() {
  // Maintenance mode: wait; today's go out once it's off
  if (!isAdminConfigured() || (await maintenanceOn())) return { sent: 0 };
  const db = getSupabaseAdmin();
  const rows = await allRows((from, to) =>
    db.from("weekly_digests").select("user_id, workspace_id, last_sent_on").eq("enabled", true).order("user_id").order("workspace_id").range(from, to),
  );
  if (!rows.length) return { sent: 0 };
  const zones = await approvedTimeZones(db, rows.map((r) => r.user_id));
  let sent = 0;
  for (const row of rows) {
    // Suspended, rejected or not-yet-approved accounts get no emails
    const zone = zones.get(row.user_id);
    if (!zone) continue;
    const week = digestDueWeek(zone, row.last_sent_on);
    if (!week) continue;
    const { data: claimed } = await db
      .from("weekly_digests")
      .update({ last_sent_on: week })
      .eq("user_id", row.user_id)
      .eq("workspace_id", row.workspace_id)
      .eq("enabled", true)
      .or(`last_sent_on.is.null,last_sent_on.neq.${week}`)
      .select("user_id");
    if (!claimed?.length) continue;
    try {
      if ((await sendDigest(row.user_id, row.workspace_id)).sent) sent++;
    } catch (error) {
      console.error("[digest] send failed:", error instanceof Error ? error.message : error);
    }
  }
  return { sent };
}
