import "server-only";
import { after } from "next/server";
import { sessionCarry } from "@/lib/baba/model-switch";
import { canManage, type AppContext } from "@/lib/data/context";
import { rateLimitedShared } from "@/lib/rate-limit";
import { deployHistory } from "@/lib/sites/websites";
import { domainState, liveUrlsFor, redeployPlan, withLegacyDeploys, type DeployRow, type RedeployPlan } from "@/lib/sites/website-model";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { hostingerSummary } from "./hostinger";
import {
  apiFor,
  DeployInputError,
  finishDeployRecord,
  prepareDeploy,
  recordDeploy,
  vercelConnection,
  type DeploySource,
  type VercelConnection,
} from "./vercel";
import { promoteAndWait, runDeployment, VercelError, vercelDnsRecords, type DeploymentSummary, type DnsRecord, type ProjectInfo, type VercelApi } from "./vercel-api";

/**
 * A Vercel project on a website's page: its live addresses, domains and their DNS, its deploys
 * (Vercel's list, with who deployed what from which chat, from Baba's history), Redeploy and
 * "Make this live" (Vercel's Instant Rollback, or promote for a newer deployment). Vercel is the
 * source of truth for what's live; Baba's history adds the story. Owners and admins act.
 */

export type WebsiteDeploy = DeploymentSummary & {
  /** Serving the production domains now. */
  current: boolean;
  /** Can be made live from here (a finished production deployment that isn't live). */
  canMakeLive: boolean;
  baba: { by: string | null; source: DeployRow["source"]; zipName: string | null; siteVersion: number | null; conversationId: string | null } | null;
};

export type WebsiteDomain = {
  name: string;
  verified: boolean;
  redirect: string | null;
  state: ReturnType<typeof domainState>;
  /** What to add at the domain's DNS provider, when it isn't working yet. */
  records: DnsRecord[];
};

export type VercelWebsite =
  | { status: "not_connected" }
  | { status: "missing"; project: string; history: DeployRow[] }
  | { status: "error"; project: string; message: string; history: DeployRow[] }
  | {
      status: "ok";
      project: string;
      projectId: string;
      liveUrls: string[];
      domains: WebsiteDomain[];
      deploys: WebsiteDeploy[];
      /** Deploys only Baba's history knows (e.g. older than Vercel's list). */
      history: DeployRow[];
      /** A deploy is still being built: the page checks again shortly. */
      building: boolean;
      /** The project was rolled back: new deployments don't go live by themselves until one is made live. */
      rolledBack: { toDeploymentId: string | null; at: number | null } | null;
      redeploy: RedeployPlan;
      /** DNS is managed through the workspace's Hostinger connection (Baba can fix records there). */
      hostinger: boolean;
      historyAvailable: boolean;
    };

const legacyOf = (conn: VercelConnection) => (conn.config.deployments ?? []).map((d) => ({ project: d.project, url: d.url, at: d.at, siteId: d.siteId, production: d.production, deploymentId: d.id }));

const DONE_STATES: Record<string, DeployRow["status"]> = { READY: "ready", ERROR: "failed", BLOCKED: "failed", CANCELED: "canceled" };

async function siteForProject(ctx: AppContext, rows: DeployRow[]) {
  const siteId = rows.find((r) => r.siteId)?.siteId;
  if (!siteId) return null;
  const { data } = await ctx.supabase.from("sites").select("id, name, current_version").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  return data ? { id: data.id, name: data.name, currentVersion: data.current_version } : null;
}

/** Everything the page shows about one Vercel project. Never throws. */
export async function vercelWebsite(ctx: AppContext, project: string): Promise<VercelWebsite> {
  const conn = await vercelConnection(ctx.workspace.id).catch(() => null);
  if (!conn) return { status: "not_connected" };
  const history = await deployHistory(ctx, { project });
  history.rows = withLegacyDeploys(history.rows, legacyOf(conn), project);
  const api = apiFor(conn);
  try {
    let info = await api.project(project, { rollbackInfo: true });
    if (!info) return { status: "missing", project, history: history.rows };
    const [list, domains, hostinger] = await Promise.all([
      api.deployments(info.id, { limit: 20 }),
      api.projectDomains(project).catch(() => []),
      hostingerSummary(ctx.workspace.id).catch(() => null),
    ]);
    // A deploy that finished since the project was read: read it again, so "live now" is up to date
    if (await settleBuilding(ctx, api, info, history.rows, list)) info = (await api.project(project, { rollbackInfo: true }).catch(() => null)) ?? info;
    const currentId = info.targets?.production?.id ?? null;
    const byId = new Map(history.rows.map((r) => [r.deploymentId, r]));
    const current = list.find((d) => d.id === currentId);
    const deploys: WebsiteDeploy[] = list.map((d) => {
      const row = byId.get(d.id);
      return {
        ...d,
        current: d.id === currentId,
        canMakeLive: d.id !== currentId && d.target === "production" && d.readyState === "READY" && (d.isRollbackCandidate || (current ? d.createdAt > current.createdAt : true)),
        baba: row ? { by: row.createdBy, source: row.source, zipName: row.zipName, siteVersion: row.siteVersion, conversationId: row.conversationId } : null,
      };
    });
    const listed = new Set(list.map((d) => d.id));
    const productionDomains = domains.filter((d) => !d.gitBranch).map((d) => d.name);
    const lastRequest = info.lastAliasRequest;
    const site = await siteForProject(ctx, history.rows);
    return {
      status: "ok",
      project,
      projectId: info.id,
      liveUrls: [
        ...liveUrlsFor([...productionDomains.filter((d) => !domains.find((x) => x.name === d)?.redirect), ...(info.targets?.production?.alias ?? [])]),
        // Paths of other domains it's shown at (vercel_add_path), e.g. https://6wix.com/bb
        ...(conn.config.paths ?? []).filter((p) => p.project === project).map((p) => `https://${p.host}${p.path}`),
      ],
      domains: await Promise.all(
        domains
          .filter((d) => !d.name.endsWith(".vercel.app"))
          .map(async (d): Promise<WebsiteDomain> => {
            const dns = await vercelDnsRecords(api, d.name, { apexName: d.apexName, verified: d.verified, verification: d.verification }).catch(() => null);
            const state = domainState({ verified: d.verified, misconfigured: dns ? dns.misconfigured : null, redirect: d.redirect });
            return { name: d.name, verified: d.verified, redirect: d.redirect, state, records: state.tone === "ok" ? [] : (dns?.records ?? []) };
          }),
      ),
      deploys,
      history: history.rows.filter((r) => !listed.has(r.deploymentId)),
      building: list.some((d) => !DONE_STATES[d.readyState]) || history.rows.some((r) => r.status === "building" && Date.now() - Date.parse(r.createdAt) < 30 * 60_000),
      rolledBack: lastRequest?.type === "rollback" ? { toDeploymentId: lastRequest.toDeploymentId ?? null, at: lastRequest.requestedAt ?? null } : null,
      redeploy: redeployPlan({ rows: history.rows, currentId, site }),
      hostinger: Boolean(hostinger),
      historyAvailable: history.available,
    };
  } catch (error) {
    return { status: "error", project, message: error instanceof Error ? error.message : "Vercel didn't answer.", history: history.rows };
  }
}

/**
 * Deploys started from the page finish in the background; if that was cut short, the history still
 * says "building". Settle them from Vercel's answer, and make a finished redeploy live if the project
 * was rolled back (Vercel then leaves new deployments waiting), as the person asked for.
 * Returns whether anything finished.
 */
async function settleBuilding(ctx: AppContext, api: VercelApi, info: ProjectInfo, rows: DeployRow[], list: DeploymentSummary[]) {
  const building = rows.filter((r) => r.status === "building" && r.deploymentId);
  if (!building.length) return false;
  let settled = false;
  const db = getSupabaseAdmin();
  for (const row of building) {
    const d = list.find((x) => x.id === row.deploymentId);
    if (!d) continue;
    const status = DONE_STATES[d.readyState];
    if (!status) continue;
    if (status === "ready" && row.production && d.readySubstate === "STAGED" && row.source !== "rollback" && canManage(ctx.workspace.role)) {
      await api.promote(info.id, d.id).catch((e) => console.error("[websites] promote", e instanceof Error ? e.message : e));
    }
    await db
      .from("vercel_deploys")
      .update({ status, finished_at: new Date().toISOString(), error: status === "ready" ? null : (d.errorMessage ?? `Vercel: ${d.readyState}`) })
      .eq("workspace_id", ctx.workspace.id)
      .eq("deployment_id", row.deploymentId)
      .eq("status", "building");
    row.status = status;
    settled = true;
  }
  return settled;
}

export class WebsiteActionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

async function actionSetup(ctx: AppContext, project: string) {
  if (!canManage(ctx.workspace.role)) throw new WebsiteActionError("Only owners and admins can deploy websites.", 403);
  const conn = await vercelConnection(ctx.workspace.id);
  if (!conn) throw new WebsiteActionError("Vercel isn't connected to this workspace. Connect it on the Integrations page.", 409);
  const api = apiFor(conn);
  const info = await api.project(project, { rollbackInfo: true });
  if (!info) throw new WebsiteActionError(`There's no Vercel project called "${project}" on the connected account.`, 404);
  return { conn, api, info };
}

const explain = (error: unknown) => (error instanceof VercelError || error instanceof DeployInputError ? error.message : error instanceof Error ? error.message : "Vercel didn't answer.");

/**
 * Redeploy: the newest version of what this project was last deployed from (see redeployPlan).
 * Uploads and starts the deploy now, then follows it in the background (the page shows its
 * progress from Vercel). Returns as soon as Vercel has accepted it.
 */
export async function redeployWebsite(ctx: AppContext, project: string): Promise<{ deploymentId: string; url: string; label: string }> {
  const { conn, api, info } = await actionSetup(ctx, project);
  const wait = await rateLimitedShared(`vercel-deploy:${ctx.workspace.id}`, 30, 60 * 60_000);
  if (wait) throw new WebsiteActionError(`Too many Vercel deployments this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, 429);
  const history = await deployHistory(ctx, { project });
  history.rows = withLegacyDeploys(history.rows, legacyOf(conn), project);
  const plan = redeployPlan({ rows: history.rows, currentId: info.targets?.production?.id ?? null, site: await siteForProject(ctx, history.rows) });
  if (plan.kind === "none") throw new WebsiteActionError(plan.detail, 409);

  try {
    if (plan.kind === "rebuild") {
      const created = await api.rebuild(project, plan.deploymentId, { source: "baba" });
      const url = `https://${created.url}`;
      const rowId = await recordDeploy(ctx, conn, { project, production: true, deploymentId: created.id, url, status: "building", source: "rebuild" });
      follow(api, project, created, rowId);
      return { deploymentId: created.id, url, label: plan.label };
    }
    const source: DeploySource = plan.kind === "site" ? { kind: "site", siteId: plan.siteId } : { kind: "zip", zipName: plan.zipName, sessionIds: await chatSessions(ctx, plan.conversationId) };
    const prepared = await prepareDeploy(api, ctx, project, source);
    const created = await api.deploy({
      project,
      files: prepared.files,
      production: true,
      framework: prepared.framework,
      meta: { source: "baba", ...(prepared.site ? { babaSiteId: prepared.site.id } : {}) },
    });
    const url = `https://${created.url}`;
    const rowId = await recordDeploy(ctx, conn, {
      project,
      production: true,
      deploymentId: created.id,
      url,
      status: "building",
      source: prepared.site ? "site" : "zip",
      site: prepared.site,
      siteVersion: prepared.siteVersion,
      zipName: prepared.zipName,
      conversationId: plan.kind === "zip" ? plan.conversationId : null,
      siteAddresses: prepared.siteAddresses,
      fileCount: prepared.files.length,
    });
    follow(api, project, created, rowId);
    return { deploymentId: created.id, url, label: plan.label };
  } catch (error) {
    if (error instanceof WebsiteActionError) throw error;
    throw new WebsiteActionError(explain(error), error instanceof DeployInputError ? 409 : 502);
  }
}

/** Follows a started deploy to the end in the background and updates the history. */
function follow(api: VercelApi, project: string, created: Awaited<ReturnType<VercelApi["deploy"]>>, rowId: string | null) {
  after(async () => {
    try {
      // Within the route's time; if it runs out, the page settles it from Vercel's answer
      const run = await runDeployment(api, { project, files: [], production: true, framework: "static", created, timeoutMs: 4 * 60_000 });
      await finishDeployRecord(rowId, run.ready ? "ready" : run.failed ? "failed" : "building", run.url, run.ready ? null : run.text);
    } catch (error) {
      console.error("[websites] follow", error instanceof Error ? error.message : error);
    }
  });
}

/** The chat's sessions, newest first (a chat that changed model has earlier ones). Read as the person. */
async function chatSessions(ctx: AppContext, conversationId: string) {
  const { data } = await ctx.supabase.from("conversations").select("claude_session_id").eq("id", conversationId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!data?.claude_session_id) throw new WebsiteActionError("The chat that made this app no longer exists, so its zip can't be found. Ask Baba to deploy it again.", 409);
  const carry = await sessionCarry(data.claude_session_id);
  return [data.claude_session_id, ...[...carry.earlierSessions].reverse()];
}

/**
 * Makes an earlier (or, after a rollback, a newer) production deployment serve the live addresses
 * again, without a rebuild: Vercel's Instant Rollback for an older one, promote for a newer one.
 */
export async function makeDeploymentLive(ctx: AppContext, project: string, deploymentId: string): Promise<{ url: string; how: "rollback" | "promote" }> {
  const { conn, api, info } = await actionSetup(ctx, project);
  const wait = await rateLimitedShared(`vercel-deploy:${ctx.workspace.id}`, 30, 60 * 60_000);
  if (wait) throw new WebsiteActionError(`Too many Vercel changes this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, 429);
  try {
    const target = await api.deployment(deploymentId).catch(() => null);
    if (!target || (target.projectId && target.projectId !== info.id)) throw new WebsiteActionError("That deployment isn't part of this project.", 404);
    if (target.target !== "production" || target.readyState !== "READY") throw new WebsiteActionError("Only a finished live (production) deployment can be made live again.", 409);
    const currentId = info.targets?.production?.id ?? null;
    if (deploymentId === currentId) throw new WebsiteActionError("That deployment is already live.", 409);
    const currentAt = info.targets?.production?.createdAt ?? 0;
    const how: "rollback" | "promote" = (target.createdAt ?? 0) < currentAt ? "rollback" : "promote";
    if (how === "rollback") await api.rollback(info.id, deploymentId, `From Baba's Websites page by ${ctx.user.email ?? "a workspace admin"}`);
    else await promoteAndWait(api, info.id, deploymentId);
    const url = `https://${target.url}`;
    await recordDeploy(ctx, conn, { project, production: true, deploymentId, url, status: "ready", source: "rollback" });
    return { url, how };
  } catch (error) {
    if (error instanceof WebsiteActionError) throw error;
    throw new WebsiteActionError(explain(error), 502);
  }
}
