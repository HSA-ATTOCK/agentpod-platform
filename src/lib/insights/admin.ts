import "server-only";
import type { AdminContext } from "@/lib/platform/admin";
import { insightsDb, type ErrorEventRow } from "./db";
import { olderVersionFingerprints } from "./versions";

export type Insights = {
  days: number;
  since: string;
  daily: { day: string; active: number; signups: number; tasks: number; succeeded: number; failed: number }[];
  active_users: number;
  active_last_7: number;
  active_today: number;
  features: { label: string; n: number }[];
  pages: { page: string; views: number; people: number }[];
  events: { name: string; n: number; people: number }[];
  funnel: { signed_up: number; first_task: number; came_back: number };
  app_usage: { installed_app_users: number; phone_users: number; tracked_users: number };
};

export const INSIGHT_RANGES = [7, 30, 90] as const;

export function parseDays(value: string | undefined): (typeof INSIGHT_RANGES)[number] {
  const n = Number(value);
  return (INSIGHT_RANGES as readonly number[]).includes(n) ? (n as (typeof INSIGHT_RANGES)[number]) : 30;
}

/** Admin → Insights. Null with a reason when the SQL hasn't been run yet. */
export async function getInsights(_ctx: AdminContext, days: number): Promise<{ data: Insights | null; missing: boolean; error?: string }> {
  const { data, error } = await insightsDb().rpc("insights", { p_days: days });
  if (error) {
    const missing = error.code === "PGRST202" || error.code === "42883" || error.code === "42P01";
    return { data: null, missing, error: error.message };
  }
  return { data: data as Insights, missing: false };
}

export type ErrorFilter = "open" | "resolved" | "all";

/** Admin → Errors: the most recent kinds of error first (at most 200). */
export async function listErrors(_ctx: AdminContext, filter: ErrorFilter): Promise<{ rows: ErrorEventRow[]; missing: boolean }> {
  let query = insightsDb().from("error_events").select("*").order("last_seen", { ascending: false }).limit(200);
  if (filter === "open") query = query.is("resolved_at", null);
  if (filter === "resolved") query = query.not("resolved_at", "is", null);
  const { data, error } = await query;
  if (error) return { rows: [], missing: error.code === "42P01" || error.code === "PGRST205" };
  return { rows: data ?? [], missing: false };
}

export async function setErrorResolved(_ctx: AdminContext, fingerprint: string, resolved: boolean) {
  const { error } = await insightsDb()
    .from("error_events")
    .update({ resolved_at: resolved ? new Date().toISOString() : null })
    .eq("fingerprint", fingerprint);
  if (error) throw new Error(error.message);
}

/**
 * Marks resolved every open error last seen on an older version than the one running now.
 * Errors seen again after the list was read are left open, and any that happen again later reopen.
 */
export async function resolveOlderVersionErrors(_ctx: AdminContext, current = process.env.BABA_VERSION): Promise<number> {
  const startedAt = new Date().toISOString();
  const { data, error } = await insightsDb().from("error_events").select("*").is("resolved_at", null).limit(1000);
  if (error) throw new Error(error.message);
  const fingerprints = olderVersionFingerprints(data ?? [], current);
  let resolved = 0;
  for (let i = 0; i < fingerprints.length; i += 100) {
    const batch = fingerprints.slice(i, i + 100);
    const { error: updateError } = await insightsDb()
      .from("error_events")
      .update({ resolved_at: new Date().toISOString() })
      .in("fingerprint", batch)
      .is("resolved_at", null)
      .lte("last_seen", startedAt);
    if (updateError) throw new Error(updateError.message);
    resolved += batch.length;
  }
  return resolved;
}

export async function deleteErrorGroup(_ctx: AdminContext, fingerprint: string) {
  const { error } = await insightsDb().from("error_events").delete().eq("fingerprint", fingerprint);
  if (error) throw new Error(error.message);
}
