import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { allRows } from "@/lib/data/all-rows";
import { toCsv } from "@/lib/csv";
import { publicOrigin } from "@/lib/origin";
import { routes } from "@/config/routes";

const STATUSES = ["succeeded", "failed", "running", "paused", "needs_approval"] as const;
const STATUS_LABEL: Record<(typeof STATUSES)[number], string> = {
  succeeded: "Succeeded",
  failed: "Failed",
  running: "Running",
  paused: "Paused at cap",
  needs_approval: "Needs approval",
};

/**
 * GET /api/activity/export?from=ISO&status=&agent=&q= — the Activity list as a spreadsheet (CSV),
 * with the same filters as the page. Every matching task, not just the ones on screen.
 */
export async function GET(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const params = new URL(request.url).searchParams;
  const fromParam = params.get("from");
  const from = fromParam && !Number.isNaN(Date.parse(fromParam)) ? new Date(fromParam).toISOString() : new Date(Date.now() - 90 * 86_400_000).toISOString();
  const status = STATUSES.find((s) => s === params.get("status"));
  const agent = params.get("agent")?.slice(0, 80) || null;
  const query = params.get("q")?.trim().slice(0, 200) || null;

  let tasks;
  try {
    tasks = await allRows(
      (f, t) => {
        let q = ctx.supabase
          .from("tasks")
          .select("id, request, status, agents, error, cost_cents, cap_cents, started_at, finished_at, conversation_id, workflow_id, workflows (name)")
          .eq("workspace_id", ctx.workspace.id)
          .gte("started_at", from);
        if (status) q = q.eq("status", status);
        if (agent && agent !== "Baba") q = q.contains("agents", [agent]);
        if (query) q = q.ilike("request", `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        return q.order("started_at", { ascending: false }).order("id").range(f, t);
      },
      50_000,
    );
  } catch (error) {
    console.error("[activity/export]", error);
    return Response.json({ error: "Couldn't read the activity. Please try again." }, { status: 500 });
  }

  const origin = publicOrigin(request);
  const rows = tasks.map((t) => {
    const seconds = t.finished_at ? Math.max(0, Math.round((Date.parse(t.finished_at) - Date.parse(t.started_at)) / 1000)) : null;
    const workflow = (t.workflows as { name: string } | null)?.name ?? "";
    return [
      t.started_at,
      t.finished_at ?? "",
      seconds,
      STATUS_LABEL[t.status as (typeof STATUSES)[number]] ?? t.status,
      t.request,
      workflow,
      ["Baba", ...(t.agents ?? []).filter((a: string) => a !== "Baba")].join(", "),
      (t.cost_cents / 100).toFixed(2),
      t.cap_cents ? (t.cap_cents / 100).toFixed(2) : "",
      t.error ?? "",
      t.conversation_id ? `${origin}${routes.ask}?c=${t.conversation_id}` : "",
    ];
  });
  const csv = toCsv([
    ["Started (UTC)", "Finished (UTC)", "Duration (seconds)", "Status", "Request", "Workflow", "Agents", "Cost (USD)", "Spending cap (USD)", "Error", "Chat link"],
    ...rows,
  ]);
  const name = `baba-activity-${new Date().toISOString().slice(0, 10)}.csv`;
  return new Response(csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
  });
}
