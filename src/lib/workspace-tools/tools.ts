import "server-only";
import { listCustomAgentsText, runCustomAgent } from "@/lib/custom-agents/custom-agents";
import { routes } from "@/config/routes";
import type { AppContext } from "@/lib/data/context";
import { sendEmail } from "@/lib/email/mailer";
import { babaNoticeEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { notifyInApp } from "@/lib/platform/account";
import { dbQuery } from "@/lib/integrations/databases";
import { deleteMemory, memoryText, saveMemory, searchKnowledge } from "@/lib/knowledge/knowledge";
import { publishProduction, requestCustomDomain } from "@/lib/sites/production";
import { importWebsite } from "@/lib/site-import/import";
import { replicateWebsite } from "@/lib/site-import/replica";
import type { CopyProgress } from "@/types/chat";
import { readWebPage } from "@/lib/site-import/read-page";
import { weeklySummaryText } from "@/lib/briefing/weekly";
import { reviewCommentsForBaba } from "@/lib/sites/review-server";
import { domainEmailCheckForBaba } from "@/lib/domains/email-records-server";
import { undosForBaba } from "@/lib/baba/undo";
import { cleanTarget, whenText } from "@/lib/sites/schedule-update";
import { scheduledUpdatesForBaba, scheduleForBaba } from "@/lib/sites/scheduled-updates";
import { runWebSearch } from "@/lib/web-search/run";
import { previewReply } from "@/lib/sites/live-check-core";
import { checkRestoredSite, listSitesText, publishSitePreview, restoreSiteVersion } from "@/lib/sites/sites";

/**
 * Server side of baba/workspace-tools.mjs: memory, knowledge base, website previews and
 * read-only databases. Every call runs with the permissions of the person in `ctx`.
 */

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

export const WORKSPACE_TOOL_NAMES = new Set([
  "site_publish_production",
  "site_connect_domain",
  "workflow_checkpoint",
  "notify_me",
  "list_custom_agents",
  "run_custom_agent",
  "memory_list",
  "memory_save",
  "memory_delete",
  "knowledge_search",
  "site_publish_preview",
  "site_list",
  "site_restore_version",
  "request_database_connection",
  "db_query",
  "website_import",
  "website_replicate",
  "read_web_page",
  "search_web",
  "weekly_summary",
  "site_review_comments",
  "site_schedule_update",
  "site_scheduled_updates",
  "domain_email_check",
  "approved_actions",
  "approved_action_undo",
]);

/** Changes a person must approve first. */
export const WORKSPACE_NEEDS_APPROVAL = new Set(["memory_delete", "site_restore_version", "workflow_checkpoint", "site_publish_production", "site_connect_domain", "site_schedule_update", "approved_action_undo"]);

/** Actions only contributors (not viewers) may take; managers for site rollbacks. */
const WRITE_TOOLS = new Set(["memory_save", "memory_delete", "site_publish_preview", "site_restore_version", "site_publish_production", "site_connect_domain", "site_schedule_update", "approved_action_undo"]);

export const WORKSPACE_LABELS: Record<string, string> = {
  workflow_checkpoint: "Waiting for your go-ahead",
  notify_me: "Sending you a notification",
  list_custom_agents: "Checking your custom agents",
  run_custom_agent: "Your custom agent is working on a sub-task",
  memory_list: "Reading business memory",
  memory_save: "Saving to business memory",
  memory_delete: "Deleting a memory",
  knowledge_search: "Searching the knowledge base",
  site_publish_preview: "Publishing the website preview",
  site_list: "Listing websites",
  site_publish_production: "Publishing the website live",
  site_connect_domain: "Connecting your domain",
  site_restore_version: "Restoring a website version",
  request_database_connection: "Asking you to connect a database",
  db_query: "Querying your database (read-only)",
  website_import: "Reading the website: pages, logo, photos and documents",
  website_replicate: "Copying the website exactly: every page, style, font and picture",
  read_web_page: "Reading a web page",
  search_web: "Searching the web",
  weekly_summary: "Adding up what Baba did this week",
  site_review_comments: "Reading your client's comments",
  site_schedule_update: "Scheduling a website change",
  site_scheduled_updates: "Checking scheduled website changes",
  domain_email_check: "Checking the domain's email records",
  approved_actions: "Checking what can be undone",
  approved_action_undo: "Undoing an approved action",
};

export function workspaceApprovalSummary(name: string, input: Input) {
  if (name === "site_publish_production") return `Publish site ${str(input, "site_id")} live${input.version ? ` (version ${String(input.version)})` : ""}`;
  if (name === "workflow_checkpoint") return str(input, "summary").slice(0, 2000) || "Continue with the next step";
  if (name === "memory_delete") return `Delete memory entry ${str(input, "id")}`;
  if (name === "site_restore_version") return `Make version ${String(input.version)} the live preview of site ${str(input, "site_id")}`;
  if (name === "site_schedule_update") {
    const when = new Date(str(input, "run_at"));
    const at = Number.isNaN(when.getTime()) ? str(input, "run_at") || "(no time given)" : whenText(when);
    return `On ${at}, put version ${String(input.version)} of site ${str(input, "site_id")} on ${cleanTarget(input.target) === "live" ? "the live website" : "the preview link"}`;
  }
  if (name === "approved_action_undo") return `Undo an approved action (undo ${str(input, "undo_id") || "(none given)"}): ${str(input, "what").slice(0, 300) || "put back what it changed"}`;
  if (name === "site_connect_domain") return `Connect the domain ${str(input, "domain") || "(none given)"} to live site ${str(input, "site_id")}. Baba asks for a security certificate and shows the DNS records to add at your domain's provider.`;
  return name;
}

export async function runWorkspaceTool(
  name: string,
  input: Input,
  scope: { ctx: AppContext; sessionId: string; conversationId: string; onCopyProgress?: (progress: CopyProgress) => void },
): Promise<Result> {
  const { ctx } = scope;
  if (WRITE_TOOLS.has(name) && ctx.workspace.role === "viewer") {
    return { text: "The person you're working for is a Viewer in this workspace, so this change isn't allowed.", isError: true };
  }
  try {
    switch (name) {
      case "workflow_checkpoint":
        // Only reached after a person approved it (it always needs approval)
        return { text: "Approved. Continue with the next step.", isError: false };
      case "notify_me": {
        const title = str(input, "title").slice(0, 200) || "Update from Baba";
        const message = str(input, "message").slice(0, 2000);
        const link = `${routes.ask}?c=${scope.conversationId}`;
        await notifyInApp([{ userId: ctx.user.id, workspaceId: ctx.workspace.id, kind: "info", title, body: message, link }]);
        const sent = await sendEmail(babaNoticeEmail({ to: ctx.user.email, title, message, url: `${serverOrigin()}${link}` }));
        return { text: sent ? "Notified (bell menu and email)." : "Notified in the bell menu (email isn't set up on this server).", isError: false };
      }
      case "list_custom_agents":
        return { text: await listCustomAgentsText(ctx), isError: false };
      case "run_custom_agent":
        return { text: await runCustomAgent(ctx, scope, { agent: str(input, "agent"), task: str(input, "task") }), isError: false };
      case "memory_list":
        return { text: await memoryText(ctx), isError: false };
      case "memory_save": {
        const id = await saveMemory(ctx, { category: str(input, "category"), content: str(input, "content"), source: "baba", id: str(input, "id") || undefined });
        return { text: `Saved to memory (id ${id}), marked as your suggestion until the user confirms it on the Memory page.`, isError: false };
      }
      case "memory_delete":
        await deleteMemory(ctx, str(input, "id"));
        return { text: "Deleted.", isError: false };
      case "knowledge_search":
        return { text: await searchKnowledge(ctx, str(input, "query"), Number(input.limit) || 8), isError: false };
      case "site_publish_preview": {
        if (str(input, "zip_file_name").toLowerCase().endsWith("-source.zip")) {
          return { text: "That's the source zip. Publish the <name>-site.zip (the built out/ folder, index.html at the top) instead.", isError: true };
        }
        const result = await publishSitePreview(ctx, scope, {
          zipName: str(input, "zip_file_name"),
          siteName: str(input, "site_name") || undefined,
          siteId: str(input, "site_id") || undefined,
          note: str(input, "note") || undefined,
        });
        return previewReply({ name: result.name, version: result.version, fileCount: result.files.length, url: result.url, siteId: result.siteId }, result.check);
      }
      case "site_publish_production": {
        const live = await publishProduction(ctx, str(input, "site_id"), input.version ? Number(input.version) : undefined);
        return { text: `"${live.name}" version ${live.version} is live at ${live.url}`, isError: false };
      }
      case "site_connect_domain":
        if (ctx.workspace.role !== "owner" && ctx.workspace.role !== "admin") return { text: "Only owners and admins can connect a domain.", isError: true };
        return { text: await requestCustomDomain(ctx, str(input, "site_id"), str(input, "domain")), isError: false };
      case "site_list":
        return { text: await listSitesText(ctx), isError: false };
      case "site_restore_version": {
        if (ctx.workspace.role !== "owner" && ctx.workspace.role !== "admin") {
          return { text: "Only workspace owners and admins can restore a website version.", isError: true };
        }
        const restored = await restoreSiteVersion(ctx, str(input, "site_id"), Number(input.version));
        // The real link, opened like a visitor (an older version can still break, e.g. after a publishing change)
        const check = await checkRestoredSite(str(input, "site_id"), Number(input.version), restored);
        return {
          text: [`Version ${String(input.version)} is now live on the preview link.`, check?.text].filter(Boolean).join("\n"),
          isError: Boolean(check?.broken),
        };
      }
      // `return await` so a failure lands in the catch below (a plain `return promise` would escape it)
      case "db_query":
        return await dbQuery(ctx.workspace.id, input);
      case "website_import":
        return await importWebsite(ctx, scope, { url: str(input, "url"), maxPages: Number(input.max_pages) || undefined });
      case "website_replicate":
        return await replicateWebsite(ctx, scope, { url: str(input, "url"), maxPages: Number(input.max_pages) || undefined }, scope.onCopyProgress);
      case "read_web_page":
        return await readWebPage(ctx, str(input, "url"));
      case "search_web":
        return await runWebSearch({ workspaceId: ctx.workspace.id, userId: ctx.user.id, conversationId: scope.conversationId }, str(input, "query"));
      case "site_schedule_update":
        return { text: await scheduleForBaba(ctx, input), isError: false };
      case "site_scheduled_updates":
        return { text: await scheduledUpdatesForBaba(ctx, input), isError: false };
      case "domain_email_check":
        return await domainEmailCheckForBaba(ctx, input);
      case "approved_actions":
        return await undosForBaba(ctx);
      case "approved_action_undo": {
        // Only reached after a person approved it. Loaded here: custom-tools imports this file
        const { undoApprovedAction } = await import("@/lib/baba/custom-tools");
        const { UndoError } = await import("@/lib/baba/undo");
        try {
          const done = await undoApprovedAction(ctx, str(input, "undo_id"));
          return { text: done.message, isError: !done.ok };
        } catch (error) {
          if (error instanceof UndoError) return { text: error.message, isError: true };
          throw error;
        }
      }
      case "site_review_comments":
        return { text: await reviewCommentsForBaba(ctx, str(input, "site_id")), isError: false };
      case "weekly_summary":
        return await weeklySummaryText(ctx, input.weeks_ago);
      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  } catch (error) {
    return { text: error instanceof Error ? error.message : "That didn't work.", isError: true };
  }
}
