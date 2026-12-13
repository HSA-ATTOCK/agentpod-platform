import "server-only";
import { routes } from "@/config/routes";
import { notifyInApp } from "@/lib/platform/account";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { n8nApiFor, n8nConnection } from "./n8n";
import { formPayload } from "./n8n-forms";

/**
 * Sends one saved website form message on to the workspace's n8n, when the site is linked to a workflow
 * (site_n8n_forms). Runs after the visitor already has their answer; a failure never affects them.
 * The result is kept on the link (last_*), and owners and admins get one notice when sending starts failing
 * (not one per message).
 */
export async function forwardFormToN8n(input: { siteId: string; workspaceId: string; siteName: string; formName: string; reference: string; page: string | null; data: Record<string, unknown> }) {
  const db = getSupabaseAdmin();
  const { data: link, error } = await db.from("site_n8n_forms").select("webhook_path, workflow_name, last_error").eq("site_id", input.siteId).eq("workspace_id", input.workspaceId).maybeSingle();
  if (error) {
    if (isMissingTable(error)) warnMissingUpdateOnce("website forms to n8n", "site_n8n_forms");
    else console.error("[forms] couldn't read the n8n link:", error.message);
    return;
  }
  if (!link) return;

  let status: number | null = null;
  let problem: string | null = null;
  const conn = await n8nConnection(input.workspaceId).catch(() => null);
  if (!conn) problem = "n8n isn't connected to this workspace any more.";
  else {
    try {
      status = await n8nApiFor(conn.config.baseUrl, conn.key, 10_000).callWebhook(link.webhook_path, formPayload({ ...input, at: new Date() }));
      if (status === 404) problem = `n8n answered 404: nothing is listening at /webhook/${link.webhook_path} (is the workflow switched on, and is that still its Webhook path?).`;
      else if (status >= 300) problem = `n8n answered ${status}.`;
    } catch (e) {
      problem = e instanceof Error && e.name === "TimeoutError" ? "n8n didn't answer within 10 seconds." : `Couldn't reach n8n: ${e instanceof Error ? e.message : "unknown error"}`.slice(0, 400);
    }
  }
  await db.from("site_n8n_forms").update({ last_sent_at: new Date().toISOString(), last_status: status, last_error: problem }).eq("site_id", input.siteId);
  if (!problem || link.last_error) return;
  console.warn(`[forms] a form message from site ${input.siteId} didn't reach n8n: ${problem}`);
  const { data: managers } = await db.from("workspace_members").select("user_id").eq("workspace_id", input.workspaceId).in("role", ["owner", "admin"]);
  await notifyInApp(
    (managers ?? []).map((m) => ({
      userId: m.user_id,
      workspaceId: input.workspaceId,
      kind: "warning" as const,
      title: `Form messages from "${input.siteName}" aren't reaching n8n`,
      body: `${problem} The messages are still saved in Baba. Workflow: "${link.workflow_name}".`,
      link: `${routes.ask}?prompt=${encodeURIComponent(`Form messages from my website "${input.siteName}" aren't reaching my n8n workflow "${link.workflow_name}". Find out why and fix it.`)}`,
    })),
  );
}
