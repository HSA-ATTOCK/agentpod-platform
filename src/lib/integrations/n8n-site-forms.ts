import "server-only";
import type { AppContext } from "@/lib/data/context";
import { isMissingTable } from "@/lib/platform/db-updates";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { N8nApi } from "./n8n-api";
import { formHookFrom } from "./n8n-forms";

/**
 * Baba's n8n_site_form tool: which websites send their form messages on to an n8n workflow.
 * status: every website of the workspace and where its forms go. link (site_id, workflow_id): checks the
 * workflow can take them (switched-on POST webhook, no login) and links the site. unlink: stops sending.
 * Messages are still saved in Baba and emailed as before; n8n gets a copy (n8n-form-forward.ts).
 */

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const fail = (text: string): Result => ({ text, isError: true });
const NOT_SET_UP = "Sending website forms to n8n isn't set up on this server yet (database update 20270119090000_automation_extras.sql).";

async function siteOf(ctx: AppContext, siteId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(siteId)) return null;
  const { data } = await getSupabaseAdmin().from("sites").select("id, name").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  return data;
}

export async function siteFormTool(api: N8nApi, base: string, input: Input, ctx: AppContext): Promise<Result> {
  const db = getSupabaseAdmin();
  const action = str(input, "action");
  if (action === "status") {
    const [{ data: sites }, links] = await Promise.all([
      db.from("sites").select("id, name").eq("workspace_id", ctx.workspace.id).order("created_at", { ascending: true }).limit(50),
      db.from("site_n8n_forms").select("site_id, workflow_id, workflow_name, webhook_path, last_sent_at, last_status, last_error").eq("workspace_id", ctx.workspace.id),
    ]);
    if (links.error) return fail(isMissingTable(links.error) ? NOT_SET_UP : `Couldn't read the links: ${links.error.message}`);
    if (!sites?.length) return { text: "This workspace has no websites yet.", isError: false };
    const lines = sites.map((site) => {
      const link = links.data?.find((l) => l.site_id === site.id);
      if (!link) return `- "${site.name}" (site_id ${site.id}): form messages stay in Baba only.`;
      const last = link.last_sent_at ? ` Last sent ${link.last_sent_at.slice(0, 16).replace("T", " ")} UTC: ${link.last_error ? `failed. ${link.last_error}` : "reached n8n."}` : " Nothing sent yet.";
      return `- "${site.name}" (site_id ${site.id}): form messages also go to workflow "${link.workflow_name}" (workflow_id ${link.workflow_id}, ${base}/webhook/${link.webhook_path}).${last}`;
    });
    return { text: `Websites and their forms:\n${lines.join("\n")}`, isError: false };
  }

  if (ctx.workspace.role === "viewer") return fail("Viewers can't change where form messages go. Ask an owner, admin or member.");
  const site = await siteOf(ctx, str(input, "site_id"));
  if (!site) return fail("There's no website with that site_id in this workspace (action: status lists them).");

  if (action === "unlink") {
    const { data, error } = await db.from("site_n8n_forms").delete().eq("site_id", site.id).eq("workspace_id", ctx.workspace.id).select("workflow_name");
    if (error) return fail(isMissingTable(error) ? NOT_SET_UP : `Couldn't stop it: ${error.message}`);
    return { text: data?.length ? `Form messages from "${site.name}" no longer go to n8n (workflow "${data[0].workflow_name}"). They're still saved in Baba and emailed as before.` : `Form messages from "${site.name}" weren't going to n8n.`, isError: false };
  }

  const workflowId = str(input, "workflow_id");
  const wf = await api.getWorkflow(workflowId);
  const hook = formHookFrom(wf);
  if ("problem" in hook) return fail(`${hook.problem} Then link it again.`);
  const { error } = await db.from("site_n8n_forms").upsert(
    { site_id: site.id, workspace_id: ctx.workspace.id, workflow_id: wf.id ?? workflowId, workflow_name: wf.name.slice(0, 200), webhook_path: hook.path, created_by: ctx.user.id, created_at: new Date().toISOString(), last_sent_at: null, last_status: null, last_error: null },
    { onConflict: "site_id" },
  );
  if (error) return fail(isMissingTable(error) ? NOT_SET_UP : `Couldn't link it: ${error.message}`);
  return {
    text:
      `Form messages from "${site.name}" now also go to workflow "${wf.name}" (${base}/webhook/${hook.path}). They're still saved in Baba and emailed as before.\n` +
      'Each one arrives in the webhook\'s body as { form, site: { id, name }, reference, page, submitted_at, fields: { …the visitor\'s fields } }, so steps read e.g. {{ $json.body.fields.email }}.\n' +
      "To check it: n8n_test the workflow (safe: true) with that shape as sample, or send the website's form once and look at n8n_site_form action: status.",
    isError: false,
  };
}

/** The approval card for linking: which site, which workflow and address, what is sent. */
export async function siteFormApprovalText(api: N8nApi | null, base: string | null, input: Input, ctx: AppContext): Promise<string> {
  const site = await siteOf(ctx, str(input, "site_id")).catch(() => null);
  const siteName = site ? `"${site.name}"` : `website ${str(input, "site_id")}`;
  const wf = api ? await api.getWorkflow(str(input, "workflow_id")).catch(() => null) : null;
  const hook = wf ? formHookFrom(wf) : null;
  const where = wf ? `workflow "${wf.name}"${hook && "path" in hook && base ? ` (${base}/webhook/${hook.path})` : ""}` : `workflow ${str(input, "workflow_id")}`;
  return `Send every form message from ${siteName} to ${where} in your n8n as well: the visitor's fields, the form's name, the page and the reference. They're still saved in Baba and emailed as before.`;
}
