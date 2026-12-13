import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

/**
 * The Insights tables and functions (supabase/migrations/20261208140000_insights.sql), typed here
 * so the generated database types don't need regenerating for them.
 */

export type AppEventInsert = {
  user_id: string | null;
  workspace_id: string | null;
  name: string;
  page: string | null;
  props: Record<string, boolean>;
};

export type ErrorEventRow = {
  fingerprint: string;
  source: "server" | "browser" | "baba-task";
  message: string;
  location: string | null;
  count: number;
  first_seen: string;
  last_seen: string;
  last_details: Record<string, string>;
  resolved_at: string | null;
};

type Result<T> = Promise<{ data: T | null; error: { message: string; code?: string } | null }>;

type QueryChain<T> = Result<T[]> & {
  order(column: string, options?: { ascending?: boolean }): QueryChain<T>;
  limit(n: number): QueryChain<T>;
  gte(column: string, value: string): QueryChain<T>;
  is(column: string, value: null): QueryChain<T>;
  not(column: string, op: "is", value: null): QueryChain<T>;
  eq(column: string, value: string): QueryChain<T>;
};

type UpdateChain = Result<null> & {
  eq(column: "fingerprint", value: string): UpdateChain;
  in(column: "fingerprint", values: string[]): UpdateChain;
  is(column: "resolved_at", value: null): UpdateChain;
  lte(column: "last_seen", value: string): UpdateChain;
};

type InsightsDb = {
  from(table: "app_events"): { insert(row: AppEventInsert): Result<null> };
  from(table: "error_events"): {
    select(columns: string): QueryChain<ErrorEventRow>;
    update(values: Partial<ErrorEventRow>): UpdateChain;
    delete(): { eq(column: "fingerprint", value: string): Result<null> };
  };
  rpc(fn: "insights", args: { p_days: number }): Result<unknown>;
  rpc(fn: "prune_app_events"): Result<null>;
  rpc(
    fn: "record_error",
    args: { p_fingerprint: string; p_source: string; p_message: string; p_location: string | null; p_details: Record<string, string> },
  ): Result<null>;
};

export function insightsDb(): InsightsDb {
  return getSupabaseAdmin() as unknown as InsightsDb;
}
