import "server-only";
import type { AppContext } from "@/lib/data/context";
import { listMembers } from "@/lib/data/pages";
import { cloudflareSites } from "@/lib/integrations/cloudflare";
import { vercelConnection } from "@/lib/integrations/vercel";
import { vercelWebsite, type VercelWebsite } from "@/lib/integrations/vercel-website";
import { deployHistory, toSiteBrief } from "./websites";
import { mergeWebsites, withCloudflare, type DeployRow, type LegacyDeploy, type WebsiteListItem } from "./website-model";

/** What a website's page needs besides the site itself: its Vercel projects, chats and names. */
export async function websitePageData(ctx: AppContext, find: (items: WebsiteListItem[]) => WebsiteListItem | undefined, site?: Parameters<typeof toSiteBrief>[0]) {
  const [history, conn, members, onCloudflare] = await Promise.all([
    deployHistory(ctx),
    vercelConnection(ctx.workspace.id).catch(() => null),
    listMembers(ctx).catch(() => []),
    cloudflareSites(ctx.workspace.id),
  ]);
  const legacy: LegacyDeploy[] = (conn?.config.deployments ?? []).map((d) => ({ project: d.project, url: d.url, at: d.at, siteId: d.siteId, production: d.production, deploymentId: d.id }));
  const item = find(withCloudflare(mergeWebsites({ sites: site ? [toSiteBrief(site)] : [], deploys: history.rows, legacy }), onCloudflare));
  if (!item) return null;
  const vercel: { project: string; data: VercelWebsite }[] = await Promise.all(item.vercelProjects.map(async (project) => ({ project, data: await vercelWebsite(ctx, project) })));
  // Every chat this website came up in, for the files and the "in <chat>" links
  const deployChats = history.rows.filter((r: DeployRow) => item.vercelProjects.includes(r.project)).map((r) => r.conversationId);
  const cloudflareChats = (item.cloudflare?.history ?? []).map((h) => h.conversationId);
  const chatIds = [...new Set([...item.conversationIds, ...deployChats, ...cloudflareChats].filter((c): c is string => Boolean(c)))];
  const { data: chats } = chatIds.length
    ? await ctx.supabase.from("conversations").select("id, title").eq("workspace_id", ctx.workspace.id).in("id", chatIds)
    : { data: [] as { id: string; title: string }[] };
  return {
    item,
    vercel,
    conversationIds: item.conversationIds,
    names: {
      people: Object.fromEntries(members.map((m) => [m.userId, m.name || m.email])),
      chats: Object.fromEntries((chats ?? []).map((c) => [c.id, c.title])),
    },
  };
}

/**
 * The Baba website a Vercel project was last deployed from (if that website still exists), so a
 * link to the project's page (from a chat's deploy card, say) can open the website's page instead.
 */
export async function siteForProject(ctx: AppContext, project: string): Promise<string | null> {
  const [history, conn] = await Promise.all([deployHistory(ctx, { project }), vercelConnection(ctx.workspace.id).catch(() => null)]);
  const candidates = [
    ...history.rows.map((r) => ({ siteId: r.siteId, at: r.createdAt })),
    ...(conn?.config.deployments ?? []).filter((d) => d.project === project).map((d) => ({ siteId: d.siteId ?? null, at: d.at })),
  ]
    .filter((c): c is { siteId: string; at: string } => Boolean(c.siteId))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const ids = [...new Set(candidates.map((c) => c.siteId))];
  if (!ids.length) return null;
  const { data } = await ctx.supabase.from("sites").select("id").eq("workspace_id", ctx.workspace.id).in("id", ids);
  const existing = new Set((data ?? []).map((s) => s.id));
  return ids.find((id) => existing.has(id)) ?? null;
}
