import "server-only";
import type { AppContext } from "@/lib/data/context";
import { cloudflareHistoryView, cloudflareRedeployPlan, type CloudflareRedeployPlan } from "@/lib/sites/website-model";
import { CloudflareError } from "./cloudflare-api";
import { checkAddress, CloudflareActionError, cloudflareApiFor, cloudflareConnection, cloudflareSites, deploySite } from "./cloudflare";

/**
 * A Baba website on the workspace's Cloudflare account, as its page shows it (like the Vercel panel):
 * live addresses, each connected domain and whether it answers, the deploy history, what Redeploy
 * would do, and which earlier versions can be made live again.
 */

export type CloudflareDomainState = { name: string; tone: "ok" | "waiting" | "unknown"; text: string };

export type CloudflareWebsite =
  | { status: "not_connected" }
  | { status: "missing"; worker: string }
  | {
      status: "ok";
      worker: string;
      accountName: string;
      siteId: string;
      liveUrls: string[];
      domains: CloudflareDomainState[];
      /** Cloudflare couldn't be asked just now: the addresses are the ones Baba saved. */
      problem: string | null;
      liveVersion: number | null;
      currentVersion: number | null;
      plan: CloudflareRedeployPlan;
      history: ReturnType<typeof cloudflareHistoryView>;
    };

export class WebsiteActionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const isDev = (url: string) => url.endsWith(".workers.dev");

export async function cloudflareWebsite(ctx: AppContext, worker: string): Promise<CloudflareWebsite> {
  const conn = await cloudflareConnection(ctx.workspace.id).catch(() => null);
  if (!conn) return { status: "not_connected" };
  const hosting = (await cloudflareSites(ctx.workspace.id)).find((h) => h.worker === worker);
  if (!hosting) return { status: "missing", worker };
  const { data: site } = await ctx.supabase
    .from("sites")
    .select("id, current_version, site_versions (version)")
    .eq("id", hosting.siteId)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
  if (!site) return { status: "missing", worker };

  const devUrls = hosting.urls.filter(isDev);
  let domains: CloudflareDomainState[];
  let problem: string | null = null;
  try {
    const attached = await cloudflareApiFor(conn).workerDomains(conn.config.accountId, { service: worker });
    domains = await Promise.all(
      attached.map(async (d) => {
        const check = await checkAddress(d.hostname, 6000);
        return check.ok
          ? { name: d.hostname, tone: "ok" as const, text: `Working: it ${check.text}.` }
          : { name: d.hostname, tone: "waiting" as const, text: "Connected, but not answering yet. Cloudflare is issuing the https certificate, which can take up to 15 minutes." };
      }),
    );
  } catch (error) {
    problem = error instanceof Error ? error.message : "Cloudflare didn't answer.";
    domains = hosting.urls.filter((u) => !isDev(u)).map((u) => ({ name: u.replace(/^https:\/\//, ""), tone: "unknown" as const, text: "Couldn't check it just now." }));
  }
  // Paths of other domains (6wix.com/bb): whether each answers
  const paths = hosting.paths ?? [];
  const pathStates = await Promise.all(
    paths.map(async (url) => {
      const name = url.replace(/^https:\/\//, "").replace(/\/$/, "");
      const check = await checkAddress(name, 6000);
      return check.ok
        ? { name, tone: "ok" as const, text: `Working: it ${check.text}. Shown under a path of ${name.split("/")[0]}; the rest of that domain isn't changed.` }
        : { name, tone: "waiting" as const, text: `Not answering: ${check.text}.` };
    }),
  );
  domains = [...domains, ...pathStates];
  const saved = (site.site_versions ?? []).map((v) => v.version);
  return {
    status: "ok",
    worker,
    accountName: conn.config.accountName,
    siteId: site.id,
    liveUrls: [...domains.map((d) => `https://${d.name}${d.name.includes("/") ? "/" : ""}`), ...devUrls],
    domains,
    problem,
    liveVersion: hosting.version,
    currentVersion: site.current_version,
    plan: cloudflareRedeployPlan(site.current_version, hosting.version),
    history: cloudflareHistoryView(hosting.history, hosting.version, saved),
  };
}

async function run(ctx: AppContext, worker: string, version: number | null) {
  const conn = await cloudflareConnection(ctx.workspace.id).catch(() => null);
  if (!conn) throw new WebsiteActionError("Cloudflare isn't connected to this workspace any more.", 409);
  const hosting = (await cloudflareSites(ctx.workspace.id)).find((h) => h.worker === worker);
  if (!hosting) throw new WebsiteActionError(`Baba hasn't put a website on Cloudflare as "${worker}".`, 404);
  try {
    return await deploySite({ ctx, conn, siteId: hosting.siteId, worker, version, how: version === null ? "redeploy" : "rollback" });
  } catch (error) {
    if (error instanceof CloudflareActionError) throw new WebsiteActionError(error.message, error.status);
    if (error instanceof CloudflareError) throw new WebsiteActionError(error.message, 502);
    throw error;
  }
}

/** Puts the website's newest version on Cloudflare again (owners and admins). */
export const redeployCloudflare = (ctx: AppContext, worker: string) => run(ctx, worker, null);

/** Puts an earlier (or newer) saved version of the website live on Cloudflare (owners and admins). */
export const makeCloudflareVersionLive = (ctx: AppContext, worker: string, version: number) => run(ctx, worker, version);
