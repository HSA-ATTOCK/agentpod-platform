import "server-only";
import { sessionCarry } from "@/lib/baba/model-switch";
import { listSessionFiles } from "@/lib/baba/server";
import { canDownload } from "@/lib/baba/files";
import type { AppContext } from "@/lib/data/context";
import { cloudflareSites } from "@/lib/integrations/cloudflare";
import { apiFor, vercelConnection } from "@/lib/integrations/vercel";
import { previewUrl } from "@/lib/sites/sites";
import type { Database } from "@/types/database";
import { mergeWebsites, withCloudflare, type DeployRow, type LegacyDeploy, type SiteBrief, type WebsiteListItem } from "./website-model";

/**
 * Websites in one place (the Websites page and each website's page): Baba's previewed websites and
 * the projects Baba put on the workspace's Vercel account. See website-model.ts for how they merge.
 */

type DeployDbRow = Database["public"]["Tables"]["vercel_deploys"]["Row"];

export function toDeployRow(r: DeployDbRow): DeployRow {
  return {
    project: r.project,
    deploymentId: r.deployment_id,
    url: r.url,
    production: r.production,
    status: r.status,
    source: r.source,
    siteId: r.site_id,
    siteVersion: r.site_version,
    zipName: r.zip_name,
    conversationId: r.conversation_id,
    createdBy: r.created_by,
    createdAt: r.created_at,
    error: r.error,
  };
}

/** Baba's deploy history for the workspace (newest first), read as the person. Empty until the migration has run. */
export async function deployHistory(ctx: AppContext, filter: { project?: string } = {}): Promise<{ available: boolean; rows: DeployRow[] }> {
  let query = ctx.supabase.from("vercel_deploys").select("*").eq("workspace_id", ctx.workspace.id).order("created_at", { ascending: false }).limit(filter.project ? 100 : 500);
  if (filter.project) query = query.eq("project", filter.project);
  const { data, error } = await query;
  if (error) {
    if (!/does not exist|schema cache/i.test(error.message)) console.error("[websites] history", error.message);
    return { available: false, rows: [] };
  }
  return { available: true, rows: (data ?? []).map(toDeployRow) };
}

type SiteRowFields = { id: string; name: string; slug: string; status: string; expires_at: string; current_version: number | null; production_url: string | null; custom_domain: string | null; domain_status: string | null; conversation_id: string | null; updated_at: string };

export function toSiteBrief(s: SiteRowFields, now = new Date().toISOString()): SiteBrief {
  return {
    id: s.id,
    name: s.name,
    previewUrl: previewUrl(s.slug),
    status: s.status,
    expired: s.expires_at < now,
    currentVersion: s.current_version,
    productionUrl: s.production_url,
    customDomain: s.custom_domain,
    domainStatus: s.domain_status,
    conversationId: s.conversation_id,
    updatedAt: s.updated_at,
  };
}

/** Every website in the workspace, newest first. Asks Vercel once for live addresses (skipped if it fails). */
export async function listWebsites(ctx: AppContext): Promise<{ items: WebsiteListItem[]; vercelConnected: boolean; vercelProblem: string | null }> {
  const [{ data: siteRows }, history, conn, onCloudflare] = await Promise.all([
    ctx.supabase
      .from("sites")
      .select("id, name, slug, status, expires_at, current_version, production_url, custom_domain, domain_status, conversation_id, updated_at")
      .eq("workspace_id", ctx.workspace.id)
      .order("created_at", { ascending: false }),
    deployHistory(ctx),
    vercelConnection(ctx.workspace.id).catch(() => null),
    cloudflareSites(ctx.workspace.id),
  ]);
  const legacy: LegacyDeploy[] = (conn?.config.deployments ?? []).map((d) => ({ project: d.project, url: d.url, at: d.at, siteId: d.siteId, production: d.production }));
  let projectDomains: Map<string, string[]> | null = null;
  let vercelProblem: string | null = null;
  if (conn && (history.rows.length || legacy.length)) {
    try {
      const projects = await apiFor(conn).projects(100);
      projectDomains = new Map(projects.map((p) => [p.name, p.productionDomains]));
    } catch (error) {
      vercelProblem = error instanceof Error ? error.message : "Vercel didn't answer.";
    }
  }
  const now = new Date().toISOString();
  return {
    items: withCloudflare(mergeWebsites({ sites: (siteRows ?? []).map((s) => toSiteBrief(s, now)), deploys: history.rows, legacy, projectDomains }), onCloudflare),
    vercelConnected: Boolean(conn),
    vercelProblem,
  };
}

export type ChatFiles = {
  conversationId: string;
  title: string;
  files: { id: string; name: string; bytes: number | null; createdAt: string; expiresAt: string | null }[];
  /** Claude couldn't list this chat's files just now. */
  problem?: boolean;
};

/**
 * The zips Baba made in these chats (the newest of each name), to download from a website's page.
 * Only chats the person can see (read through Row Level Security). At most 5 chats.
 */
export async function websiteFiles(ctx: AppContext, conversationIds: string[]): Promise<ChatFiles[]> {
  const ids = [...new Set(conversationIds)].slice(0, 5);
  if (!ids.length) return [];
  const { data } = await ctx.supabase.from("conversations").select("id, title, claude_session_id").eq("workspace_id", ctx.workspace.id).in("id", ids);
  const now = Date.now();
  const out = await Promise.all(
    (data ?? []).map(async (c): Promise<ChatFiles> => {
      if (!c.claude_session_id) return { conversationId: c.id, title: c.title, files: [] };
      try {
        const carry = await sessionCarry(c.claude_session_id);
        const seen = new Set<string>();
        const files: ChatFiles["files"] = [];
        for (const sessionId of [c.claude_session_id, ...[...carry.earlierSessions].reverse()]) {
          for (const f of await listSessionFiles(sessionId).catch(() => [])) {
            if (!f.filename.toLowerCase().endsWith(".zip") || seen.has(f.filename) || !canDownload(f, now)) continue;
            seen.add(f.filename);
            files.push({ id: f.id, name: f.filename, bytes: typeof f.size_bytes === "number" ? f.size_bytes : null, createdAt: f.created_at, expiresAt: (f as { expires_at?: string | null }).expires_at ?? null });
          }
        }
        return { conversationId: c.id, title: c.title, files };
      } catch (error) {
        console.error("[websites] files", error instanceof Error ? error.message : error);
        return { conversationId: c.id, title: c.title, files: [], problem: true };
      }
    }),
  );
  // In the order asked (the website's own chat first)
  return ids.map((id) => out.find((c) => c.conversationId === id)).filter((c): c is ChatFiles => Boolean(c));
}
