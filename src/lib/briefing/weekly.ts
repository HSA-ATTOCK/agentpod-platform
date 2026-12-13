import "server-only";
import type { AppContext } from "@/lib/data/context";
import { allRows } from "@/lib/data/all-rows";
import { summarizeWeek, weekRange } from "./weekly-summary";

/**
 * Counts one week of a workspace's work for the weekly "what Baba did" summary (the
 * weekly_summary tool and the "Baba noticed" card). Runs with the person's own permissions.
 */
export async function buildWeeklySummary(ctx: AppContext, weeksAgo = 1, now = new Date()) {
  const db = ctx.supabase;
  const ws = ctx.workspace.id;
  const { start, end } = weekRange(now, weeksAgo);
  const from = `${start}T00:00:00.000Z`;
  const to = `${end}T00:00:00.000Z`;
  const count = (query: PromiseLike<{ count: number | null }>) => Promise.resolve(query).then((r) => r.count ?? 0);
  const [tasks, approvals, filesMade] = await Promise.all([
    allRows((a, b) =>
      db.from("tasks").select("status, cost_cents, workflow_id, request, agents").eq("workspace_id", ws).gte("started_at", from).lt("started_at", to).order("id").range(a, b),
    ),
    count(db.from("tool_approvals").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("status", "approved").gte("decided_at", from).lt("decided_at", to)),
    count(db.from("files").select("id", { count: "exact", head: true }).eq("workspace_id", ws).gte("created_at", from).lt("created_at", to)),
  ]);
  return summarizeWeek({ workspaceName: ctx.workspace.name, start, tasks, approvals, filesMade });
}

/** The weekly_summary tool: last week by default, up to 12 weeks back (0 = this week so far). */
export async function weeklySummaryText(ctx: AppContext, weeksAgo: unknown) {
  // Viewers don't see what the workspace spends (same as the monthly report)
  if (ctx.workspace.role === "viewer") return { text: "The weekly summary shows what the workspace spends, so it's for members, not Viewers.", isError: true };
  const n = weeksAgo === undefined || weeksAgo === null || weeksAgo === "" ? 1 : Number(weeksAgo);
  if (!Number.isInteger(n) || n < 0 || n > 12) return { text: "weeks_ago must be a whole number from 0 (this week so far) to 12.", isError: true };
  const summary = await buildWeeklySummary(ctx, n);
  return { text: `${summary.text}\n\n(Week runs Monday to Monday, UTC. Time saved is a rough estimate.)`, isError: false };
}
