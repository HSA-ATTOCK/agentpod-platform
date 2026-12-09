import { babaGate } from "@/lib/baba/conversations";
import type { PastTask } from "@/lib/estimate";

/** Longer than this from start to end means it waited on someone (an approval, a cap): left out. */
const MAX_MS = 3 * 60 * 60 * 1000;

/**
 * GET /api/baba/estimate — the workspace's recent finished tasks, shortened, so the Ask page can
 * guess a new task's time and cost as the person types (lib/estimate.ts). Only what members can
 * already see on the Activity page.
 */
export async function GET() {
  const gate = await babaGate({ write: false });
  if (!gate.ok) return gate.response;
  const since = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await gate.ctx.supabase
    .from("tasks")
    .select("request, cost_cents, started_at, finished_at")
    .eq("workspace_id", gate.ctx.workspace.id)
    .eq("status", "succeeded")
    .not("finished_at", "is", null)
    .gte("started_at", since)
    .order("started_at", { ascending: false })
    .limit(300);
  if (error) return Response.json({ tasks: [] }, { headers: { "Cache-Control": "no-store" } });
  const tasks: PastTask[] = (data ?? []).flatMap((row) => {
    const ms = Date.parse(row.finished_at ?? "") - Date.parse(row.started_at);
    if (!(ms > 0 && ms <= MAX_MS)) return [];
    return [{ request: row.request.slice(0, 200), cents: Math.max(0, row.cost_cents ?? 0), ms }];
  });
  return Response.json({ tasks }, { headers: { "Cache-Control": "no-store" } });
}
