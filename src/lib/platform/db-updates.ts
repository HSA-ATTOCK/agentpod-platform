/**
 * The database updates (supabase/migrations) and the tables each one creates, so Baba can tell
 * when one hasn't been run yet: Admin → System health lists them, and a background check whose
 * table is missing waits quietly (one warning per server start) instead of logging the same
 * error every few minutes. tests/unit/db-updates.test.ts keeps this list in step with the folder.
 * No "server-only" import: unit tests use this file directly.
 */

export const DATABASE_UPDATES: { file: string; tables: string[] }[] = [
  {
    file: "20261122170000_initial_schema.sql",
    tables: ["profiles", "workspaces", "workspace_members", "workspace_invites", "conversations", "conversation_items", "tasks", "files", "workflows", "integrations", "notification_preferences"],
  },
  { file: "20261123150000_integrations.sql", tables: ["integration_credentials", "tool_approvals"] },
  { file: "20261124090000_platform_admin.sql", tables: ["platform_accounts", "platform_settings", "subscription_plans", "workspace_limits", "agent_registry", "audit_logs", "notifications"] },
  { file: "20261124091000_memory_knowledge_sites.sql", tables: ["memory_entries", "knowledge_documents", "knowledge_chunks", "sites", "site_versions"] },
  { file: "20261124110000_custom_agents.sql", tables: ["custom_agents"] },
  { file: "20261126092000_workflow_steps_versions.sql", tables: ["workflow_versions"] },
  { file: "20261126093000_stripe_billing.sql", tables: ["workspace_billing", "stripe_events"] },
  { file: "20261126100000_site_form_submissions.sql", tables: ["site_form_submissions"] },
  { file: "20261126120000_daily_briefings.sql", tables: ["daily_briefings"] },
  { file: "20261208090000_push_subscriptions.sql", tables: ["push_subscriptions"] },
  { file: "20261208120000_notification_extras.sql", tables: ["weekly_digests"] },
  { file: "20261208140000_insights.sql", tables: ["app_events", "error_events"] },
  { file: "20261209090000_baba_followers.sql", tables: ["baba_followers"] },
  { file: "20261209120000_workspace_requests.sql", tables: ["workspace_requests"] },
  { file: "20261210090000_chat_model_picks.sql", tables: ["chat_model_picks", "user_chat_settings"] },
  { file: "20261210100000_trusted_actions.sql", tables: ["trusted_actions"] },
  { file: "20261211090000_websites_and_waitlist.sql", tables: ["vercel_deploys", "waitlist_entries"] },
  { file: "20261226090000_message_feedback.sql", tables: ["message_feedback"] },
  { file: "20261227090000_feedback_lessons.sql", tables: ["baba_lessons"] },
  { file: "20261229090000_conversation_shares.sql", tables: ["conversation_shares"] },
  { file: "20261231090000_maintenance_visitors.sql", tables: ["maintenance_visitors"] },
  { file: "20270108090000_monthly_reports.sql", tables: ["monthly_reports"] },
  { file: "20270109090000_social_posts.sql", tables: ["social_posts"] },
  { file: "20270110090000_whatsapp_messages.sql", tables: ["whatsapp_messages"] },
  { file: "20270111090000_bookings.sql", tables: ["booking_pages", "bookings"] },
  { file: "20270113090000_site_link_checks.sql", tables: ["site_link_checks"] },
  { file: "20270114090000_site_visits.sql", tables: ["site_visit_days", "site_visitors"] },
  { file: "20270115090000_support_access.sql", tables: ["support_access"] },
  { file: "20270116090000_chat_agent_models.sql", tables: ["agent_team_copies"] },
  { file: "20270117090000_integration_shares.sql", tables: ["integration_shares"] },
  { file: "20270118090000_workspace_controls.sql", tables: ["workspace_controls", "chat_cap_raises", "task_templates", "message_comments"] },
  { file: "20270119090000_automation_extras.sql", tables: ["n8n_workflow_versions", "site_n8n_forms", "site_review_links", "site_review_comments", "site_scheduled_updates", "action_undos"] },
  { file: "20270120090000_admin_weekly_reports.sql", tables: ["admin_weekly_reports"] },
  { file: "20270121090000_spend_guards.sql", tables: ["spend_guards"] },
  { file: "20270122090000_seo_watch.sql", tables: ["seo_watch"] },
  { file: "20270123090000_status_page.sql", tables: ["status_notices", "status_days"] },
  { file: "20270124090000_backup_checks.sql", tables: ["backup_checks"] },
  { file: "20270125090000_usage_billing.sql", tables: ["usage_reports"] },
];

/** True when Supabase says a column doesn't exist (a database update that adds columns hasn't been run). */
export function isMissingColumn(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  return error.code === "42703" || error.code === "PGRST204" || /column .* does not exist|Could not find the '.*' column/i.test(error.message ?? "");
}

/** True when Supabase says a table doesn't exist (its database update hasn't been run). */
export function isMissingTable(error: unknown) {
  if (!error) return false;
  const e = error as { code?: string; message?: string };
  if (e.code === "42P01" || e.code === "PGRST205") return true;
  return /Could not find the table|relation "[^"]+" does not exist/i.test(typeof e.message === "string" ? e.message : String(error));
}

/** The update that creates a table (for messages that say exactly which file to run). */
export const updateFor = (table: string) => DATABASE_UPDATES.find((u) => u.tables.includes(table))?.file ?? null;

/** The updates with at least one missing table, in the order to run them. probe(table) reads nothing (limit 0). */
export async function missingDatabaseUpdates(probe: (table: string) => PromiseLike<{ error: unknown }>) {
  const results = await Promise.all(
    DATABASE_UPDATES.map(async (update) => {
      const missingTables: string[] = [];
      for (const table of update.tables) {
        const { error } = await Promise.resolve(probe(table)).then(
          (r) => r,
          (error: unknown) => ({ error }),
        );
        if (isMissingTable(error)) missingTables.push(table);
      }
      return { ...update, missingTables };
    }),
  );
  return results.filter((u) => u.missingTables.length > 0);
}

const warned = new Set<string>();

/** One warning per server start for a feature whose table is missing, saying which file to run. */
export function warnMissingUpdateOnce(feature: string, table: string) {
  if (warned.has(table)) return;
  warned.add(table);
  const file = updateFor(table) ?? "the newest database updates";
  console.warn(`[database] ${feature} are paused: the database update ${file} hasn't been run yet. Run it in Supabase → SQL Editor (Admin → System health lists every update that's missing).`);
}
