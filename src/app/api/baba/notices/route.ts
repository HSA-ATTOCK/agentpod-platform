import { babaGate } from "@/lib/baba/conversations";
import { buildWeeklySummary } from "@/lib/briefing/weekly";
import { timeText, weekRange } from "@/lib/briefing/weekly-summary";
import { heyreachUnreadReplies } from "@/lib/integrations/heyreach";
import { n8nFailures } from "@/lib/integrations/n8n";
import { failedDeploys, type Notice } from "@/lib/notices";
import { submissionMeta } from "@/lib/sites/submission-format";
import { isAdminConfigured } from "@/lib/supabase/admin";

const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/**
 * GET /api/baba/notices — things Baba noticed in this workspace, for the "Baba noticed" cards on
 * the Ask screen: failed Vercel deploys, broken n8n automations, new website form messages, unread HeyReach replies,
 * actions waiting for approval, the person's own tasks that stopped with an error and last week's
 * "what Baba did" summary. Only what
 * the person can already see elsewhere in the app. Viewers get none (they can't act on them).
 */
export async function GET() {
  const gate = await babaGate({ write: false });
  if (!gate.ok) return gate.response;
  const { ctx } = gate;
  const headers = { "Cache-Control": "no-store" };
  if (ctx.workspace.role === "viewer") return Response.json({ notices: [] }, { headers });
  const ws = ctx.workspace.id;
  const db = ctx.supabase;

  const [deploys, forms, approvals, tasks, replies, automations, week] = await Promise.all([
    db.from("vercel_deploys").select("id, project, status, created_at").eq("workspace_id", ws).gte("created_at", ago(3 * DAY)).order("created_at", { ascending: false }).limit(100),
    db.from("site_form_submissions").select("id, site_id, data, created_at").eq("workspace_id", ws).gte("created_at", ago(14 * DAY)).order("created_at", { ascending: false }).limit(300),
    db.from("tool_approvals").select("id, created_at").eq("workspace_id", ws).eq("status", "pending").order("created_at", { ascending: false }).limit(100),
    db.from("tasks").select("id, request, status, conversation_id, started_at").eq("workspace_id", ws).eq("created_by", ctx.user.id).gte("started_at", ago(2 * DAY)).order("started_at", { ascending: false }).limit(40),
    // HeyReach needs the server's secret key to read the saved connection
    isAdminConfigured() ? heyreachUnreadReplies(ws).catch(() => null) : Promise.resolve(null),
    // Broken n8n automations (switched on, latest run failed in the last 3 days); n8n gets 8 seconds
    isAdminConfigured() ? Promise.race([n8nFailures(ws, 3 * DAY).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 8000))]) : Promise.resolve(null),
    // Last week's "what Baba did" summary, offered all this week
    buildWeeklySummary(ctx, 1).catch(() => null),
  ]);

  const notices: Notice[] = [];

  if (week?.finished) {
    const { start, end } = weekRange(new Date(), 1);
    const subject = `${week.finished} ${week.finished === 1 ? "task" : "tasks"} done`;
    notices.push({ id: `weekly:${start}`, kind: "weekly_summary", keys: [start], subject, ref: `${timeText(week.minutes)}`, at: `${end}T00:00:00.000Z` });
  }

  if (replies) notices.push({ id: "heyreach_replies", kind: "heyreach_replies", keys: replies.keys, at: replies.at });

  for (const f of (automations ?? []).slice(0, 3)) {
    notices.push({ id: `n8n_failed:${f.workflowId}`, kind: "n8n_failed", keys: f.failedRunIds, subject: f.name, ref: f.workflowId, at: f.lastFailedAt });
  }

  for (const deploy of failedDeploys(deploys.data ?? [])) {
    notices.push({ id: `deploy_failed:${deploy.project}`, kind: "deploy_failed", keys: [deploy.id], subject: deploy.project, at: deploy.created_at });
  }

  const openForms = (forms.data ?? []).filter((f) => !submissionMeta((f.data ?? {}) as Record<string, string>).doneAt);
  const siteIds = [...new Set(openForms.map((f) => f.site_id))];
  if (siteIds.length) {
    const { data: sites } = await db.from("sites").select("id, name").eq("workspace_id", ws).in("id", siteIds);
    for (const site of sites ?? []) {
      const mine = openForms.filter((f) => f.site_id === site.id);
      notices.push({ id: `form_messages:${site.id}`, kind: "form_messages", keys: mine.map((f) => f.id), subject: site.name, href: `/sites/${site.id}#messages`, at: mine[0].created_at });
    }
  }

  const waiting = approvals.data ?? [];
  if (waiting.length) notices.push({ id: "approvals", kind: "approvals", keys: waiting.map((a) => a.id), href: "/approvals", at: waiting[0].created_at });

  // Per chat, only when its latest task failed (a later good run means it was already sorted)
  const latest = new Map<string, NonNullable<typeof tasks.data>[number]>();
  for (const task of tasks.data ?? []) if (task.conversation_id && !latest.has(task.conversation_id)) latest.set(task.conversation_id, task);
  for (const task of [...latest.values()].filter((t) => t.status === "failed").slice(0, 2)) {
    const subject = task.request.replace(/\s+/g, " ").trim();
    notices.push({
      id: `task_failed:${task.conversation_id}`,
      kind: "task_failed",
      keys: [task.id],
      subject: subject.length > 60 ? `${subject.slice(0, 57)}…` : subject,
      href: `/ask?c=${task.conversation_id}`,
      at: task.started_at,
    });
  }

  return Response.json({ notices }, { headers });
}
