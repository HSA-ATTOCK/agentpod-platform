import "server-only";

/**
 * Whether the database has every table this version of the app needs.
 *
 * Deploys don't run database migrations: each one in supabase/migrations is run by hand in the
 * Supabase SQL editor (docs/DEPLOYMENT_GUIDE.md). A forgotten one used to show up only as errors (on
 * 2026-12-11 the scheduler logged "Could not find the table 'public.monthly_reports' in the schema
 * cache" every 5 minutes) or not at all, where a feature ignores the error. Admin → System health and
 * GET /api/health?tables=1 (which the deploy workflow reads) check these tables and name the missing
 * ones with the migration that creates each.
 */

/**
 * Every table the migrations create → the last migration that creates it (the one to run if it's
 * missing). tests/unit/database-tables.test.ts reads supabase/migrations and fails when a migration
 * adds, drops or renames a table without this list following.
 */
export const REQUIRED_TABLES: Readonly<Record<string, string>> = {
  profiles: "20261122170000_initial_schema.sql",
  workspaces: "20261122170000_initial_schema.sql",
  workspace_members: "20261122170000_initial_schema.sql",
  workspace_invites: "20261122170000_initial_schema.sql",
  conversations: "20261122170000_initial_schema.sql",
  conversation_items: "20261122170000_initial_schema.sql",
  tasks: "20261122170000_initial_schema.sql",
  files: "20261122170000_initial_schema.sql",
  workflows: "20261122170000_initial_schema.sql",
  integrations: "20261122170000_initial_schema.sql",
  notification_preferences: "20261122170000_initial_schema.sql",
  tool_approvals: "20261123150000_integrations.sql",
  // First made in 20261123150000_integrations.sql; dropped and made again, one row per connection
  integration_credentials: "20261123160000_multi_connections.sql",
  platform_accounts: "20261124090000_platform_admin.sql",
  platform_settings: "20261124090000_platform_admin.sql",
  subscription_plans: "20261124090000_platform_admin.sql",
  workspace_limits: "20261124090000_platform_admin.sql",
  agent_registry: "20261124090000_platform_admin.sql",
  audit_logs: "20261124090000_platform_admin.sql",
  notifications: "20261124090000_platform_admin.sql",
  memory_entries: "20261124091000_memory_knowledge_sites.sql",
  knowledge_documents: "20261124091000_memory_knowledge_sites.sql",
  knowledge_chunks: "20261124091000_memory_knowledge_sites.sql",
  sites: "20261124091000_memory_knowledge_sites.sql",
  site_versions: "20261124091000_memory_knowledge_sites.sql",
  custom_agents: "20261124110000_custom_agents.sql",
  workflow_versions: "20261126092000_workflow_steps_versions.sql",
  workspace_billing: "20261126093000_stripe_billing.sql",
  stripe_events: "20261126093000_stripe_billing.sql",
  site_form_submissions: "20261126100000_site_form_submissions.sql",
  daily_briefings: "20261126120000_daily_briefings.sql",
  push_subscriptions: "20261208090000_push_subscriptions.sql",
  rate_limit_hits: "20261208110000_rate_limits.sql",
  weekly_digests: "20261208120000_notification_extras.sql",
  app_events: "20261208140000_insights.sql",
  error_events: "20261208140000_insights.sql",
  baba_followers: "20261209090000_baba_followers.sql",
  workspace_requests: "20261209120000_workspace_requests.sql",
  chat_model_picks: "20261210090000_chat_model_picks.sql",
  user_chat_settings: "20261210090000_chat_model_picks.sql",
  trusted_actions: "20261210100000_trusted_actions.sql",
  vercel_deploys: "20261211090000_websites_and_waitlist.sql",
  waitlist_entries: "20261211090000_websites_and_waitlist.sql",
  message_feedback: "20261226090000_message_feedback.sql",
  baba_lessons: "20261227090000_feedback_lessons.sql",
  conversation_shares: "20261229090000_conversation_shares.sql",
  maintenance_visitors: "20261231090000_maintenance_visitors.sql",
  monthly_reports: "20270108090000_monthly_reports.sql",
  social_posts: "20270109090000_social_posts.sql",
  whatsapp_messages: "20270110090000_whatsapp_messages.sql",
  booking_pages: "20270111090000_bookings.sql",
  bookings: "20270111090000_bookings.sql",
};

type DbError = { code?: string; message?: string };

/**
 * The table isn't in the database: PostgREST's "not in the schema cache" (PGRST205), or Postgres's
 * "relation does not exist" (42P01) when PostgREST's cache hadn't caught up with a dropped table.
 */
export function isMissingTableError(error: DbError | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "PGRST205" || error.code === "42P01") return true;
  return /could not find the table|relation "[^"]*" does not exist/i.test(error.message ?? "");
}

/**
 * The part of the Supabase client the check uses. The generated database types only know some of the
 * tables, so pass the admin client as `db as unknown as TableReader`.
 */
export type TableReader = {
  from(table: string): { select(columns: string): { limit(count: number): PromiseLike<{ error: DbError | null }> } };
};

export type MissingTable = { table: string; migration: string };

export type TableCheck = {
  /** How many tables were asked for */
  checked: number;
  missing: MissingTable[];
  /** Asked for, but the answer was another error (so it may well be there) */
  failed: { table: string; error: string }[];
};

/** How many tables are asked for at once (a few of the database's connections, not all of them). */
const AT_ONCE = 8;

async function ask(db: TableReader, table: string): Promise<DbError | null> {
  try {
    // A GET that reads no rows. Not a `head: true` count: a HEAD answer has no body, and the client
    // reports PostgREST's bodiless 404 for a missing table as success.
    const { error } = await db.from(table).select("*").limit(0);
    return error;
  } catch (error) {
    return { message: error instanceof Error ? error.message : String(error) };
  }
}

/** Asks the database (the admin client, which isn't limited by row level security) for each table. */
export async function checkTables(db: TableReader, tables: Readonly<Record<string, string>> = REQUIRED_TABLES): Promise<TableCheck> {
  const list = Object.entries(tables);
  const errors: (DbError | null)[] = new Array(list.length).fill(null);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, list.length) }, async () => {
      while (next < list.length) {
        const i = next++;
        errors[i] = await ask(db, list[i][0]);
      }
    }),
  );
  const result: TableCheck = { checked: list.length, missing: [], failed: [] };
  list.forEach(([table, migration], i) => {
    const error = errors[i];
    if (!error) return;
    if (isMissingTableError(error)) result.missing.push({ table, migration });
    else result.failed.push({ table, error: error.message || error.code || "Unknown error" });
  });
  return result;
}

/** The migrations to run, oldest first (the order they must run in), each with its missing tables. */
export function missingByMigration(missing: MissingTable[]): { migration: string; tables: string[] }[] {
  const byFile = new Map<string, string[]>();
  for (const { table, migration } of missing) byFile.set(migration, [...(byFile.get(migration) ?? []), table]);
  return [...byFile.keys()].sort().map((migration) => ({ migration, tables: byFile.get(migration)!.sort() }));
}

// The last check per client (there's one admin client per server)
const recent = new WeakMap<TableReader, { at: number; result: Promise<TableCheck> }>();

/**
 * For the public /api/health: a check from the last `maxAgeMs` is reused (calls that arrive while one
 * runs share it), so calling it often can't turn into dozens of database queries per call. Admin →
 * System health always asks afresh.
 */
export function recentTableCheck(db: TableReader, maxAgeMs = 60_000): Promise<TableCheck> {
  const now = Date.now();
  let last = recent.get(db);
  if (!last || now - last.at >= maxAgeMs) {
    last = { at: now, result: checkTables(db) };
    recent.set(db, last);
  }
  return last.result;
}
