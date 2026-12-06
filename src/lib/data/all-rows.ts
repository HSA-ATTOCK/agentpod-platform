import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

const PAGE = 1000;

/**
 * Reads every row of a query, a page at a time. Supabase returns at most 1,000 rows per request,
 * so totals summed from one request (like a busy month's spending) would silently come out too low.
 * page(from, to) must build the query with a stable order and .range(from, to).
 */
export async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, max = 100_000): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; from < max; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(`Couldn't read all rows: ${(error as { message?: string }).message ?? String(error)}`);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

/** What a workspace's tasks cost since a moment (ISO time), in cents. Counts every task, not just the first 1,000. */
export async function taskCentsSince(supabase: SupabaseClient<Database>, workspaceId: string, sinceIso: string) {
  const rows = await allRows((from, to) =>
    supabase.from("tasks").select("cost_cents").eq("workspace_id", workspaceId).gte("started_at", sinceIso).order("id").range(from, to),
  );
  return rows.reduce((sum, row) => sum + (row.cost_cents ?? 0), 0);
}
