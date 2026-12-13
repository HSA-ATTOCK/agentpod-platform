import "server-only";
import { fetch as undiciFetch } from "undici";
import { inputNamesBabaHost, isBabaHost, OWN_SITE_REFUSAL } from "@/lib/app-host";
import { canManage, type AppContext } from "@/lib/data/context";
import { publicOnlyAgent } from "@/lib/net/public-only";
import { audit } from "@/lib/platform/account";
import { rateLimitedShared } from "@/lib/rate-limit";
import { credentialSource, withConnectionUse } from "./sharing";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { CloudflareDeployEntry, CloudflareHosting } from "@/lib/sites/website-model";
import type { Json } from "@/types/database";
import {
  apexOf,
  CloudflareError,
  cloudflareDomain,
  conflictingRecords,
  createCloudflareApi,
  mountPatterns,
  mountUrl,
  recordsText,
  siteMount,
  TOKEN_HELP,
  workerName,
  wwwPartner,
  type CloudflareAccount,
  type CloudflareApi,
  type CloudflareDnsRecord,
  type CloudflareZone,
  type SiteMount,
  type WorkerRoute,
} from "./cloudflare-api";
import { decrypt, encrypt } from "./crypto";
import { hostingerSummary } from "./hostinger";
import { babaSiteFiles } from "./vercel";

/**
 * Cloudflare connection: the workspace pastes a Cloudflare API token into Baba's secure box (never the
 * chat). It's encrypted in integration_credentials and only used by this server, for api.cloudflare.com.
 * Baba can then:
 * - put a website it already previewed (site_id) on the workspace's own Cloudflare account, as a Worker
 *   with static assets, at <name>.<account>.workers.dev (forms keep sending to Baba);
 * - connect the user's own domain to it. If the domain's DNS is at Cloudflare, Cloudflare makes the DNS
 *   record and the https certificate itself; Baba only removes the old website records for that exact
 *   name when the user agreed (email records are never touched). If the domain isn't on Cloudflare yet,
 *   Baba can add it, and the user then switches its nameservers at their registrar.
 * - show it under a path of another domain the account runs (6wix.com/bb), with a Worker route: the
 *   site's Worker takes the path off and adds it back to the site's links.
 * Deploying and changing a domain or path need a person's approval.
 */

export const CLOUDFLARE_PROVIDER = "cloudflare";

/** `origins`: a Baba website's addresses on Cloudflare (workers.dev, own domains), for its forms. */
/** `mounts`: paths of other domains that show the site (6wix.com/bb), through Worker routes. */
type DeploymentRecord = { worker: string; url: string; at: string; siteId?: string; origins: string[]; version?: number; history?: CloudflareDeployEntry[]; mounts?: SiteMount[] };
export type CloudflareConfig = {
  accountId: string;
  accountName: string;
  accounts: CloudflareAccount[];
  /** acme in acme.workers.dev (null until the account picks one in the dashboard). */
  subdomain: string | null;
  deployments?: DeploymentRecord[];
  connectedAt: string;
};

export type CloudflareConnection = { id: string; config: CloudflareConfig; token: string };

/** Overridable in tests and for a self-hosted API proxy. */
const apiBase = () => process.env.CLOUDFLARE_API_URL || undefined;
const apiFor = (token: string): CloudflareApi => createCloudflareApi(token, { baseUrl: apiBase() });
export const cloudflareApiFor = (conn: CloudflareConnection) => apiFor(conn.token);

export async function cloudflareConnection(workspaceId: string): Promise<CloudflareConnection | null> {
  const db = getSupabaseAdmin();
  const { data: row } = await db
    .from("integrations")
    .select("id, config")
    .eq("workspace_id", workspaceId)
    .eq("provider", CLOUDFLARE_PROVIDER)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row) return null;
  const source = await credentialSource(row.id, workspaceId);
  const { data: cred } = await db.from("integration_credentials").select("secret_enc").eq("integration_id", source.id).maybeSingle();
  if (!cred) return null;
  return { id: row.id, config: row.config as unknown as CloudflareConfig, token: decrypt(cred.secret_enc) };
}

/** What the Integrations page and the chat card show (never the token). */
export async function cloudflareSummary(workspaceId: string) {
  const conn = await withConnectionUse("read", () => cloudflareConnection(workspaceId)).catch(() => null);
  if (!conn) return null;
  const { accountId, accountName, accounts, subdomain, deployments = [], connectedAt } = conn.config;
  return { accountId, accountName, accounts, subdomain, connectedAt, deployments: deployments.slice(0, 10).map((d) => ({ worker: d.worker, url: d.url, at: d.at, domains: [...d.origins.filter((o) => !o.endsWith(".workers.dev")), ...(d.mounts ?? []).map(mountUrl)] })) };
}

/** A Baba website's addresses on the workspace's Cloudflare account, for the form endpoint. Never throws. */
export async function cloudflareOriginsForSite(workspaceId: string, siteId: string) {
  try {
    const { data } = await getSupabaseAdmin()
      .from("integrations")
      .select("config")
      .eq("workspace_id", workspaceId)
      .eq("provider", CLOUDFLARE_PROVIDER)
      .limit(1)
      .maybeSingle();
    const deployments = (data?.config as unknown as CloudflareConfig | null)?.deployments ?? [];
    const mine = deployments.filter((d) => d.siteId === siteId);
    return [...new Set([...mine.flatMap((d) => d.origins), ...mine.flatMap((d) => (d.mounts ?? []).map((m) => `https://${m.host}`))])];
  } catch {
    return [];
  }
}

/** A Worker's deploys, newest first. Sites put there before the history was kept get one entry for what's live. */
function historyOf(d: DeploymentRecord): CloudflareDeployEntry[] {
  if (d.history?.length) return d.history;
  return d.version !== undefined ? [{ at: d.at, by: null, siteVersion: d.version, conversationId: null, status: "ready", how: "chat" }] : [];
}

/**
 * The Baba websites on the workspace's Cloudflare account, for the Websites page: where each lives
 * (own domains first, then the workers.dev address), when and which version. Never throws.
 */
export async function cloudflareSites(workspaceId: string): Promise<CloudflareHosting[]> {
  try {
    const { data } = await getSupabaseAdmin()
      .from("integrations")
      .select("config")
      .eq("workspace_id", workspaceId)
      .eq("provider", CLOUDFLARE_PROVIDER)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const deployments = (data?.config as unknown as CloudflareConfig | null)?.deployments ?? [];
    return deployments
      .filter((d): d is DeploymentRecord & { siteId: string } => Boolean(d.siteId))
      .map((d) => {
        const all = [...new Set([...d.origins, ...(d.url ? [d.url] : [])])];
        const paths = (d.mounts ?? []).map(mountUrl);
        return {
          siteId: d.siteId,
          worker: d.worker,
          urls: [...all.filter((o) => !o.endsWith(".workers.dev")), ...paths, ...all.filter((o) => o.endsWith(".workers.dev"))],
          paths,
          at: d.at,
          version: d.version ?? null,
          history: historyOf(d),
        };
      });
  } catch {
    return [];
  }
}

export function cleanCloudflareToken(raw: string) {
  const token = raw.trim().replace(/^Bearer\s+/i, "");
  if (token.length < 20 || token.length > 500 || /\s/.test(token)) throw new Error("That doesn't look like a Cloudflare API token. Copy the whole token Cloudflare showed when you created it.");
  return token;
}

const ACCOUNT_ID = /^[0-9a-f]{32}$/i;

/**
 * Checks the token with Cloudflare, then saves it (replacing any earlier Cloudflare connection).
 * Account: the one asked for, else the first the token can reach.
 */
export async function connectCloudflare(input: { ctx: AppContext; token: string; accountId?: string | null }) {
  const token = cleanCloudflareToken(input.token);
  const wanted = input.accountId?.trim() || null;
  if (wanted && !ACCOUNT_ID.test(wanted)) throw new Error("That isn't a Cloudflare account ID (32 letters and numbers, shown on the dashboard's account home page).");
  const api = apiFor(token);
  let accounts = await api.accounts().catch((error: unknown) => {
    // A token limited to one account may not list accounts: the account ID then has to be given
    if (wanted) return [] as CloudflareAccount[];
    throw error;
  });
  if (wanted && !accounts.some((a) => a.id === wanted)) accounts = [await api.account(wanted), ...accounts];
  const account = wanted ? accounts.find((a) => a.id === wanted)! : accounts[0];
  if (!account) throw new Error(`This token can't reach any Cloudflare account. ${TOKEN_HELP} Or paste your account ID too.`);
  // The token must be able to work with Workers on that account (it lists them)
  await api.workers(account.id);
  const subdomain = await api.workersSubdomain(account.id).catch(() => null);

  const config: CloudflareConfig = { accountId: account.id, accountName: account.name, accounts: accounts.slice(0, 20), subdomain, connectedAt: new Date().toISOString() };
  const db = getSupabaseAdmin();
  // Keep what Baba put there before (so forms on those sites keep sending visitors back)
  const earlier = await cloudflareConnection(input.ctx.workspace.id).catch(() => null);
  if (earlier?.config.accountId === account.id && earlier.config.deployments) config.deployments = earlier.config.deployments;
  await db.from("integrations").delete().eq("workspace_id", input.ctx.workspace.id).eq("provider", CLOUDFLARE_PROVIDER);
  const { data: row, error } = await db
    .from("integrations")
    .insert({
      workspace_id: input.ctx.workspace.id,
      provider: CLOUDFLARE_PROVIDER,
      label: account.name || "Cloudflare",
      status: "connected",
      connected_by: input.ctx.user.id,
      config: config as unknown as Json,
    })
    .select("id")
    .single();
  if (error || !row) {
    if (/quota|limit/i.test(error?.message ?? "")) throw new Error("Your plan's limit on connected tools is reached. Remove one on the Integrations page, or upgrade.");
    throw new Error(`Couldn't save the Cloudflare connection: ${error?.message ?? "unknown error"}`);
  }
  const { error: credError } = await db
    .from("integration_credentials")
    .upsert({ integration_id: row.id, workspace_id: input.ctx.workspace.id, secret_enc: encrypt(token), updated_at: new Date().toISOString() });
  if (credError) {
    await db.from("integrations").delete().eq("id", row.id);
    throw new Error(`Couldn't save the Cloudflare token: ${credError.message}`);
  }
  await audit({
    actorId: input.ctx.user.id,
    actorEmail: input.ctx.user.email,
    workspaceId: input.ctx.workspace.id,
    action: "integration.cloudflare_connected",
    targetType: "integration",
    targetId: row.id,
    details: { account: account.name },
  });
  return { accountId: account.id, accountName: account.name, accounts: config.accounts, subdomain };
}

/** Switches to another account the same token can reach. */
export async function setCloudflareAccount(ctx: AppContext, accountId: string) {
  const conn = await cloudflareConnection(ctx.workspace.id);
  if (!conn) throw new Error("Cloudflare isn't connected.");
  const account = conn.config.accounts.find((a) => a.id === accountId);
  if (!account) throw new Error("That account isn't available to this token.");
  const api = apiFor(conn.token);
  await api.workers(account.id);
  const subdomain = await api.workersSubdomain(account.id).catch(() => null);
  const config: CloudflareConfig = { ...conn.config, accountId: account.id, accountName: account.name, subdomain };
  await getSupabaseAdmin().from("integrations").update({ config: config as unknown as Json, label: account.name }).eq("id", conn.id);
  return { accountId: account.id, accountName: account.name, subdomain };
}

export async function disconnectCloudflare(ctx: AppContext) {
  await getSupabaseAdmin().from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", CLOUDFLARE_PROVIDER);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.cloudflare_disconnected" });
}

// ---- Tools Baba calls ----

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

/** Tools answered here (the card tool, cloudflare_connect, is shown by custom-tools.ts). */
export const CLOUDFLARE_TOOL_NAMES = new Set(["cloudflare_status", "cloudflare_deploy", "cloudflare_add_domain", "cloudflare_add_path", "cloudflare_remove_path", "cloudflare_check_domain", "cloudflare_dns_records"]);
export const CLOUDFLARE_NEEDS_APPROVAL = new Set(["cloudflare_deploy", "cloudflare_add_domain", "cloudflare_add_path", "cloudflare_remove_path"]);
export const CLOUDFLARE_CARD_TOOLS = new Set(["cloudflare_connect"]);
/** Approved tools that can take a while: they finish after the approval click has been answered. */
export const CLOUDFLARE_LONG_RUNNING = new Set(["cloudflare_deploy", "cloudflare_add_path"]);

export const CLOUDFLARE_LABELS: Record<string, string> = {
  cloudflare_connect: "Asking you to connect Cloudflare",
  cloudflare_status: "Checking your Cloudflare account",
  cloudflare_deploy: "Putting it on Cloudflare",
  cloudflare_add_domain: "Connecting your domain on Cloudflare",
  cloudflare_add_path: "Putting the website on your domain's path",
  cloudflare_remove_path: "Taking the website off that path",
  cloudflare_check_domain: "Checking your domain on Cloudflare",
  cloudflare_dns_records: "Reading DNS records on Cloudflare",
};

const nameFrom = (input: Input) => {
  try {
    return workerName(str(input, "site_name") || "baba-site");
  } catch {
    return str(input, "site_name");
  }
};

export function cloudflareApprovalSummary(name: string, input: Input) {
  if (name === "cloudflare_deploy") {
    const version = Number.isInteger(input.version) && Number(input.version) > 0 ? ` (version ${String(input.version)} of the website)` : "";
    return `Put website ${str(input, "site_id")}${version} on your Cloudflare account as "${nameFrom(input)}" (its live address there)${input.replace_other_site === true ? ", replacing what's there now under that name" : ""}`;
  }
  if (name === "cloudflare_add_domain") {
    const domain = str(input, "domain");
    const parts = [`Connect ${domain}${input.include_www === false ? "" : " (and its www address)"} to the Cloudflare site "${nameFrom(input)}"`];
    if (input.add_to_cloudflare === true) parts.push(`add ${domain} to your Cloudflare account if it isn't there yet (you then switch its nameservers)`);
    if (input.replace_existing === true) parts.push("replace the old website records for those addresses (email records stay)");
    return parts.join("; ");
  }
  if (name === "cloudflare_add_path" || name === "cloudflare_remove_path") {
    let where = `${str(input, "domain")}${str(input, "path") ? ` ${str(input, "path")}` : ""}`;
    try {
      where = mountUrl(siteMount(str(input, "domain"), str(input, "path") || undefined));
    } catch {
      // shown as given
    }
    if (name === "cloudflare_remove_path") return `Stop showing the Cloudflare site "${nameFrom(input)}" at ${where} (the rest of the domain isn't touched)`;
    const parts = [`Show the Cloudflare site "${nameFrom(input)}" at ${where} (a Cloudflare Worker route; the rest of the domain isn't touched)`];
    if (input.proxy_existing === true) parts.push("turn on Cloudflare's proxy (orange cloud) for that domain's website records");
    if (input.replace_existing === true) parts.push("replace the Worker route that's on that path now");
    return parts.join("; ");
  }
  return name;
}

const NOT_CONNECTED =
  "Cloudflare isn't connected to this workspace yet. Call cloudflare_connect: it shows a secure box in the chat for the user's Cloudflare API token. Then try again.";

function explain(error: unknown) {
  if (error instanceof CloudflareError) return error.message;
  return error instanceof Error ? error.message : "Something went wrong talking to Cloudflare.";
}

export async function runCloudflareTool(name: string, input: Input, scope: { ctx: AppContext; conversationId?: string | null }): Promise<Result> {
  const { ctx } = scope;
  const conn = await cloudflareConnection(ctx.workspace.id);
  if (!conn) return { text: NOT_CONNECTED, isError: true };
  const api = apiFor(conn.token);
  // No domain, route or path of Baba's own is used, and no Worker is put in front of Baba
  if (CLOUDFLARE_NEEDS_APPROVAL.has(name) && inputNamesBabaHost(input)) return { text: OWN_SITE_REFUSAL, isError: true };
  try {
    switch (name) {
      case "cloudflare_status":
        return { text: await statusText(api, conn), isError: false };
      case "cloudflare_deploy":
        return await deploy(conn, ctx, input, scope.conversationId ?? null);
      case "cloudflare_add_domain":
        return await addDomain(api, conn, ctx, input);
      case "cloudflare_add_path":
        return await addPath(api, conn, ctx, input, scope.conversationId ?? null);
      case "cloudflare_remove_path":
        return await removePath(api, conn, ctx, input);
      case "cloudflare_check_domain":
        return await checkDomain(api, conn, input);
      case "cloudflare_dns_records":
        return await dnsRecords(api, conn, input);
      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  } catch (error) {
    return { text: explain(error), isError: true };
  }
}

const workersDevUrl = (worker: string, subdomain: string | null) => (subdomain ? `https://${worker}.${subdomain}.workers.dev` : null);

async function statusText(api: CloudflareApi, conn: CloudflareConnection) {
  const { accountId, accountName, accounts } = conn.config;
  const [workers, zones, subdomain] = await Promise.all([
    api.workers(accountId).catch(() => []),
    api.zones(accountId).catch(() => [] as CloudflareZone[]),
    api.workersSubdomain(accountId).catch(() => conn.config.subdomain),
  ]);
  const lines = [
    `Connected to the Cloudflare account "${accountName}".${accounts.length > 1 ? ` Other accounts the token can use (changed on the Integrations page): ${accounts.filter((a) => a.id !== accountId).map((a) => a.name).join(", ")}.` : ""}`,
    subdomain
      ? `Sites get addresses like https://<name>.${subdomain}.workers.dev.`
      : "The account has no workers.dev address yet: sites can still be put there and given the user's own domain, or the user picks a workers.dev name once in the Cloudflare dashboard (Workers & Pages).",
    zones.length
      ? `Domains in the account:\n${zones.map((z) => `- ${z.name}: ${z.status === "active" ? "active (DNS run by Cloudflare)" : `${z.status} (waiting for the nameservers to be switched to ${z.nameServers.join(" and ")})`}`).join("\n")}`
      : "No domains in the account yet.",
    workers.length ? `Workers (sites and apps), newest first:\n${workers.slice(0, 20).map((w) => `- ${w.name}`).join("\n")}` : "No Workers yet.",
    conn.config.deployments?.length
      ? `Put there by Baba recently:\n${conn.config.deployments
          .slice(0, 8)
          .map((d) => `- ${d.worker}: ${[...d.origins, ...(d.mounts ?? []).map(mountUrl)].join(", ") || d.url} (${d.at.slice(0, 10)}${d.siteId ? `, Baba site ${d.siteId}` : ""})`)
          .join("\n")}`
      : "",
  ];
  return lines.filter(Boolean).join("\n\n");
}

/** Saves where a Baba website lives on Cloudflare (newest first, one per Worker, 20 at most). */
async function remember(workspaceId: string, conn: CloudflareConnection, record: DeploymentRecord) {
  const fresh = (await cloudflareConnection(workspaceId).catch(() => null)) ?? conn;
  const earlier = (fresh.config.deployments ?? []).find((d) => d.worker === record.worker);
  const merged: DeploymentRecord = {
    ...record,
    siteId: record.siteId ?? earlier?.siteId,
    version: record.version ?? earlier?.version,
    origins: [...new Set([...record.origins, ...(earlier?.origins ?? [])])],
    mounts: record.mounts ?? earlier?.mounts,
    history: [...(record.history ?? []), ...(earlier ? historyOf(earlier) : [])].slice(0, 20),
  };
  const deployments = [merged, ...(fresh.config.deployments ?? []).filter((d) => d.worker !== record.worker)].slice(0, 20);
  await getSupabaseAdmin()
    .from("integrations")
    .update({ config: { ...fresh.config, deployments } as unknown as Json })
    .eq("id", fresh.id);
}

/** A deploy refused before anything changed (the message says why and what to do). */
export class CloudflareActionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type SiteDeploy = { worker: string; siteName: string; version: number; files: number; uploaded: number; devUrl: string | null; ownDomain: string | null };

/**
 * Puts a Baba website (its newest version, or `version`) on Cloudflare as `worker`, and records it in the
 * site's deploy history (failed attempts too). Used by Baba's cloudflare_deploy and by the website page.
 * Throws CloudflareActionError when it refuses, CloudflareError when Cloudflare fails.
 */
export async function deploySite(args: {
  ctx: AppContext;
  conn: CloudflareConnection;
  siteId: string;
  worker: string;
  version?: number | null;
  replaceOtherSite?: boolean;
  how: CloudflareDeployEntry["how"];
  conversationId?: string | null;
  /** The paths of other domains it's shown under (default: the ones it has). */
  mounts?: SiteMount[];
}): Promise<SiteDeploy> {
  const { ctx, conn, siteId, worker } = args;
  if (!canManage(ctx.workspace.role)) throw new CloudflareActionError("Only workspace owners and admins can put websites on Cloudflare.", 403);
  const wait = await rateLimitedShared(`cloudflare-deploy:${ctx.workspace.id}`, 30, 60 * 60_000);
  if (wait) throw new CloudflareActionError(`Too many Cloudflare deployments this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, 429);
  const api = apiFor(conn.token);
  const { accountId } = conn.config;
  const subdomain = (await api.workersSubdomain(accountId).catch(() => null)) ?? conn.config.subdomain;
  const earlier = (conn.config.deployments ?? []).find((d) => d.worker === worker);
  if (earlier?.siteId && earlier.siteId !== siteId && !args.replaceOtherSite) {
    throw new CloudflareActionError(
      `The Cloudflare site "${worker}" holds a different Baba website (${earlier.siteId}). Pick another site_name, or, if the user wants to replace it, call again with replace_other_site: true.`,
    );
  }
  // A Worker Baba didn't make (the user's own site or app): never replaced without being told to
  if (!earlier && !args.replaceOtherSite && (await api.workers(accountId)).some((w) => w.name === worker)) {
    throw new CloudflareActionError(
      `There's already a Worker called "${worker}" in the Cloudflare account that Baba didn't put there; deploying would replace it. Pick another site_name, or, only if the user says to replace it, call again with replace_other_site: true.`,
    );
  }
  const devUrl = workersDevUrl(worker, subdomain);
  // The address used inside the site (sitemap, share links): its own domain if it has one
  const ownDomain = earlier?.origins.find((o) => !o.endsWith(".workers.dev")) ?? null;
  const siteUrl = ownDomain ?? devUrl ?? `https://${worker}.workers.dev`;
  const mounts = args.mounts ?? earlier?.mounts ?? [];
  let built: Awaited<ReturnType<typeof babaSiteFiles>>;
  try {
    built = await babaSiteFiles(ctx, siteId, siteUrl, args.version ?? undefined);
  } catch (error) {
    throw new CloudflareActionError(error instanceof Error ? error.message : "That website couldn't be read.", 404);
  }
  const entry = (status: CloudflareDeployEntry["status"], extra: Partial<CloudflareDeployEntry> = {}): CloudflareDeployEntry => ({
    at: new Date().toISOString(),
    by: ctx.user.id,
    siteVersion: built.version,
    conversationId: args.conversationId ?? null,
    status,
    how: args.how,
    ...extra,
  });
  let result: { files: number; uploaded: number };
  try {
    result = await api.deployStatic(accountId, worker, built.files, undefined, { mounts });
  } catch (error) {
    // Kept in the site's history (if it's already on Cloudflare), so the page shows the failure
    if (earlier) await remember(ctx.workspace.id, conn, { ...earlier, history: [entry("failed", { error: explain(error).slice(0, 300) })] }).catch(() => undefined);
    throw error;
  }
  const origins = [...(devUrl ? [devUrl] : []), ...(earlier?.origins ?? [])];
  await remember(ctx.workspace.id, conn, {
    worker,
    url: ownDomain ?? devUrl ?? "",
    at: new Date().toISOString(),
    siteId: built.site.id,
    origins,
    version: built.version,
    mounts,
    history: [entry("ready", { files: result.files, uploaded: result.uploaded })],
  });
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "integration.cloudflare_deployed",
    targetType: "cloudflare_worker",
    targetId: worker,
    details: { siteId: built.site.id, version: built.version, how: args.how, files: result.files, uploaded: result.uploaded, url: devUrl },
  });
  return { worker, siteName: built.site.name, version: built.version, files: result.files, uploaded: result.uploaded, devUrl, ownDomain };
}

async function deploy(conn: CloudflareConnection, ctx: AppContext, input: Input, conversationId: string | null): Promise<Result> {
  const siteId = str(input, "site_id");
  if (!siteId) return { text: "Give site_id: a website Baba published as a preview (site_list shows them). Cloudflare hosting here is for finished static websites.", isError: true };
  const version = typeof input.version === "number" && Number.isInteger(input.version) && input.version > 0 ? input.version : null;
  const worker = workerName(str(input, "site_name") || "baba-site");
  try {
    const done = await deploySite({ ctx, conn, siteId, worker, version, replaceOtherSite: input.replace_other_site === true, how: version ? "rollback" : "chat", conversationId });
    const lines = [
      `Website "${done.siteName}" version ${done.version} is live on Cloudflare as "${worker}" (${done.files} files, ${done.uploaded} of them new or changed).`,
      done.devUrl
        ? `Address: ${done.devUrl} (it can take a minute to answer the first time).`
        : "The account has no workers.dev address yet, so the site is only reachable once a domain is connected (cloudflare_add_domain), or after the user picks a workers.dev name in the Cloudflare dashboard (Workers & Pages).",
      done.ownDomain ? `Its own domain: ${done.ownDomain} (now shows this version too).` : "",
      "Its forms still send messages to Baba. The website's page (Websites) shows its deploys, with Redeploy and Roll back.",
    ];
    return { text: lines.filter(Boolean).join("\n"), isError: false };
  } catch (error) {
    return { text: explain(error), isError: true };
  }
}

/** The nameserver instructions for a domain that isn't run by Cloudflare yet. */
function nameserverText(zone: CloudflareZone) {
  return [
    `${zone.name} is in the Cloudflare account but not active yet: Cloudflare is waiting for its nameservers to be switched.`,
    `At the company the domain was bought from (its registrar), replace the nameservers${zone.originalNameServers.length ? ` (now ${zone.originalNameServers.join(", ")})` : ""} with:\n- ${zone.nameServers.join("\n- ")}`,
    "Before switching, check that the records Cloudflare copied over include everything the domain uses, especially email (MX) records: cloudflare_dns_records shows them. Switching usually takes effect within an hour (up to a day). Then call cloudflare_add_domain again.",
  ].join("\n\n");
}

async function addDomain(api: CloudflareApi, conn: CloudflareConnection, ctx: AppContext, input: Input): Promise<Result> {
  if (!canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can connect a domain.", isError: true };
  const worker = workerName(str(input, "site_name"));
  const host = cloudflareDomain(str(input, "domain"));
  const { accountId } = conn.config;
  const workers = await api.workers(accountId);
  if (!workers.some((w) => w.name === worker)) return { text: `There's no Cloudflare site called "${worker}". Put it there first with cloudflare_deploy (or check the name with cloudflare_status).`, isError: true };
  const hosts = input.include_www === false ? [host] : [host, wwwPartner(host)];

  let zone = await api.findZone(host, accountId);
  if (!zone) {
    const hostinger = await hostingerSummary(ctx.workspace.id).catch(() => null);
    if (input.add_to_cloudflare !== true) {
      return {
        text: [
          `${apexOf(host)} isn't in this Cloudflare account. Cloudflare can only serve a custom domain whose DNS it runs, so the domain has to be added to Cloudflare first, and then its nameservers switched at the registrar (where it was bought). Its email keeps working if its records are copied over, which Cloudflare does when the domain is added.`,
          "Nothing was changed. If the user agrees, call cloudflare_add_domain again with add_to_cloudflare: true.",
          hostinger ? "The domain may be at Hostinger (connected): hostinger_dns_records shows its current records, to compare after Cloudflare copies them." : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        isError: false,
      };
    }
    zone = await api.createZone(accountId, apexOf(host));
    await api.scanDns(zone.id).catch((error) => console.error("[cloudflare] dns scan", error instanceof Error ? error.message : error));
    const copied = await api.dnsRecords(zone.id).catch(() => [] as CloudflareDnsRecord[]);
    await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.cloudflare_zone_added", targetType: "cloudflare_zone", targetId: zone.name, details: { records: copied.length } });
    return {
      text: [
        `Added ${zone.name} to the Cloudflare account.`,
        nameserverText(zone),
        copied.length ? `Records Cloudflare copied over (${copied.length}):\n${recordsText(copied, 40)}` : "Cloudflare didn't find any records to copy. If the domain has email or other services, their records must be added before the nameservers are switched.",
        copied.some((r) => r.type === "MX") ? "" : "No email (MX) records were found. If the domain receives email, those records are missing: don't switch the nameservers until they're added.",
      ]
        .filter(Boolean)
        .join("\n\n"),
      isError: false,
    };
  }
  if (zone.status !== "active") return { text: `Nothing was changed.\n\n${nameserverText(zone)}`, isError: false };

  // Records in the way: the old website records on these exact names
  const inTheWay: CloudflareDnsRecord[] = [];
  for (const h of hosts) inTheWay.push(...conflictingRecords(await api.dnsRecords(zone.id, h), h));
  const attached = await api.workerDomains(accountId, { service: worker }).catch(() => []);
  const toAttach = hosts.filter((h) => !attached.some((d) => d.hostname === h));
  if (inTheWay.length && input.replace_existing !== true) {
    return {
      text: [
        `Nothing was changed. These records already point ${hosts.join(" and ")} somewhere else:\n${recordsText(inTheWay)}`,
        "Connecting the domain replaces them, so the address shows the Cloudflare site instead (email records are left alone). If the user agrees, call cloudflare_add_domain again with replace_existing: true.",
      ].join("\n\n"),
      isError: false,
    };
  }

  const removed: CloudflareDnsRecord[] = [];
  try {
    for (const record of inTheWay) {
      await api.deleteDnsRecord(zone.id, record.id);
      removed.push(record);
    }
    for (const h of toAttach) await api.attachDomain(accountId, { hostname: h, service: worker, zoneId: zone.id });
  } catch (error) {
    // Put back what was removed, so the old site keeps working
    const restored: string[] = [];
    for (const r of removed) {
      await api
        .createDnsRecord(zone.id, { type: r.type, name: r.name, content: r.content, proxied: r.proxied, ttl: r.ttl })
        .then(() => restored.push(`${r.type} ${r.name}`))
        .catch((e) => console.error("[cloudflare] restore record", e instanceof Error ? e.message : e));
    }
    const why = explain(error);
    return { text: `Connecting the domain failed: ${why}${restored.length ? `\nThe records removed for it were put back (${restored.join(", ")}).` : ""}`, isError: true };
  }

  const conns = (conn.config.deployments ?? []).find((d) => d.worker === worker);
  await remember(ctx.workspace.id, conn, { worker, url: `https://${host}`, at: new Date().toISOString(), siteId: conns?.siteId, origins: hosts.map((h) => `https://${h}`) });
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "integration.cloudflare_domain_added",
    targetType: "cloudflare_worker",
    targetId: worker,
    details: { domains: hosts, removedRecords: removed.map((r) => `${r.type} ${r.name} ${r.content}`) },
  });
  return {
    text: [
      `${hosts.map((h) => `https://${h}`).join(" and ")} now ${hosts.length > 1 ? "show" : "shows"} the Cloudflare site "${worker}". Cloudflare made the DNS record${hosts.length > 1 ? "s" : ""} and is issuing the https certificate: it usually works within a few minutes (cloudflare_check_domain checks).`,
      removed.length ? `Old website records that were replaced (to put back by hand if ever needed):\n${recordsText(removed)}` : "",
      "Email records were not touched.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    isError: false,
  };
}

const sameMount = (a: SiteMount, b: SiteMount) => a.host === b.host && a.path === b.path;

/**
 * Shows a Baba site on Cloudflare under a path of another domain in the account (6wix.com/bb), leaving the
 * rest of that domain as it is: the site's Worker is deployed again knowing the path, then two Worker
 * routes (the path, and everything under it) send those addresses to it. The domain's website records
 * must go through Cloudflare (orange cloud) for routes to run: if there are none, Cloudflare's placeholder
 * record is added; if they don't, nothing changes unless the user agreed (proxy_existing).
 */
async function addPath(api: CloudflareApi, conn: CloudflareConnection, ctx: AppContext, input: Input, conversationId: string | null): Promise<Result> {
  if (!canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can change where a website is shown.", isError: true };
  const worker = workerName(str(input, "site_name"));
  const mount = siteMount(str(input, "domain"), str(input, "path") || undefined);
  const where = mountUrl(mount);
  const { accountId } = conn.config;
  const record = (conn.config.deployments ?? []).find((d) => d.worker === worker);
  if (!record?.siteId) return { text: `Baba hasn't put a website on Cloudflare as "${worker}". Put it there first with cloudflare_deploy (cloudflare_status lists the sites), then add the path.`, isError: true };

  const zone = await api.findZone(mount.host, accountId);
  if (!zone) {
    return {
      text: `Nothing was changed. ${apexOf(mount.host)} isn't in this Cloudflare account, and a path of a domain can only be used when Cloudflare runs the domain's DNS. The user can add the domain in the Cloudflare dashboard (Add a domain) and switch its nameservers, then ask again.`,
      isError: false,
    };
  }
  if (zone.status !== "active") return { text: `Nothing was changed.\n\n${nameserverText(zone)}`, isError: false };

  // Routes only run when the domain's address goes through Cloudflare (orange cloud)
  const [records, custom, routes] = await Promise.all([
    api.dnsRecords(zone.id, mount.host),
    api.workerDomains(accountId, { hostname: mount.host }).catch(() => []),
    api.workerRoutes(zone.id),
  ]);
  const web = records.filter((r) => r.name === mount.host && ["A", "AAAA", "CNAME"].includes(r.type));
  const notProxied = web.filter((r) => !r.proxied && !r.readOnly);
  if (!custom.length && notProxied.length && input.proxy_existing !== true) {
    return {
      text: [
        `Nothing was changed. ${mount.host} points straight to another server without going through Cloudflare (grey cloud):\n${recordsText(notProxied)}`,
        `A path like ${where} only works when ${mount.host} goes through Cloudflare (orange cloud). Turning that on keeps the current website at ${mount.host}, but its traffic then passes through Cloudflare, which can matter if that server has its own https setup. If the user agrees, call cloudflare_add_path again with proxy_existing: true. Or use a subdomain instead (cloudflare_add_domain), which doesn't touch ${mount.host}.`,
      ].join("\n\n"),
      isError: false,
    };
  }
  const patterns = mountPatterns(mount);
  const clash = routes.filter((r) => patterns.includes(r.pattern) && r.script !== worker);
  if (clash.length && input.replace_existing !== true) {
    return {
      text: `Nothing was changed. ${where} is already sent to ${clash.map((r) => (r.script ? `the Worker "${r.script}"` : "no Worker (an exception someone set up)")).join(" and ")} (${clash.map((r) => r.pattern).join(", ")}). If the user agrees to replace that, call cloudflare_add_path again with replace_existing: true.`,
      isError: false,
    };
  }

  // 1. The site's Worker, deployed again knowing the path (same version; unchanged files aren't sent)
  const before = record.mounts ?? [];
  const mounts = before.some((m) => sameMount(m, mount)) ? before : [...before, mount];
  let deployed: SiteDeploy;
  try {
    deployed = await deploySite({ ctx, conn, siteId: record.siteId, worker, version: record.version ?? null, how: "chat", conversationId, mounts });
  } catch (error) {
    return { text: `Nothing was changed on ${mount.host}: putting the site there again failed (${explain(error)}).`, isError: true };
  }

  // 2. DNS and routes; undone if a step fails
  const changed: string[] = [];
  const created: WorkerRoute[] = [];
  const removed: WorkerRoute[] = [];
  let placeholder: CloudflareDnsRecord | null = null;
  const proxied: CloudflareDnsRecord[] = [];
  try {
    if (!custom.length && !web.length) {
      placeholder = await api.createDnsRecord(zone.id, { type: "AAAA", name: mount.host, content: "100::", proxied: true, ttl: 1 });
      changed.push(`Added Cloudflare's placeholder record for ${mount.host} (AAAA 100::, through Cloudflare), because nothing was there yet.`);
    }
    if (!custom.length && notProxied.length) {
      for (const r of notProxied) proxied.push(await api.updateDnsRecord(zone.id, r.id, { proxied: true }));
      changed.push(`Turned on Cloudflare's proxy (orange cloud) for: ${notProxied.map((r) => `${r.type} ${r.name} → ${r.content}`).join(", ")}.`);
    }
    for (const r of clash) {
      await api.deleteWorkerRoute(zone.id, r.id);
      removed.push(r);
    }
    for (const pattern of patterns) {
      if (routes.some((r) => r.pattern === pattern && r.script === worker)) continue;
      created.push(await api.createWorkerRoute(zone.id, pattern, worker));
    }
  } catch (error) {
    const undo = async (what: string, step: () => Promise<unknown>) => step().catch((e) => console.error(`[cloudflare] undo ${what}`, e instanceof Error ? e.message : e));
    for (const r of created) await undo("route", () => api.deleteWorkerRoute(zone.id, r.id));
    for (const r of removed) await undo("route", () => (r.script ? api.createWorkerRoute(zone.id, r.pattern, r.script) : Promise.resolve()));
    for (const r of proxied) await undo("proxy", () => api.updateDnsRecord(zone.id, r.id, { proxied: false }));
    if (placeholder) await undo("placeholder", () => api.deleteDnsRecord(zone.id, placeholder!.id));
    await remember(ctx.workspace.id, conn, { ...record, history: [], mounts: before }).catch(() => undefined);
    const why = explain(error);
    const permission = error instanceof CloudflareError && (error.status === 403 || error.status === 401) ? " The token needs Zone → Workers Routes → Edit (part of the \"Edit Cloudflare Workers\" template) for this domain." : "";
    return { text: `Showing the site at ${where} failed: ${why}${permission}\nWhat Baba changed for it was put back; ${mount.host} is as it was.`, isError: true };
  }

  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "integration.cloudflare_path_added",
    targetType: "cloudflare_worker",
    targetId: worker,
    details: { address: where, routes: patterns, replacedRoutes: removed.map((r) => `${r.pattern} → ${r.script ?? "none"}`), placeholder: Boolean(placeholder), proxied: notProxied.map((r) => `${r.type} ${r.name}`) },
  });
  return {
    text: [
      `${where} now shows the Cloudflare site "${worker}" (website version ${deployed.version}). The rest of ${mount.host} isn't changed${placeholder ? " (there was nothing else there)" : ""}.`,
      ...changed,
      removed.length ? `Replaced the route that was there: ${removed.map((r) => `${r.pattern} → ${r.script ?? "no Worker"}`).join(", ")}.` : "",
      `The site's links are adjusted for the path (/menu/ becomes ${mount.path}/menu/), so its pages, pictures and styles load there. If a page looks broken there, it's usually a script that loads files from fixed addresses: a subdomain (cloudflare_add_domain) avoids that.`,
      "Its forms keep sending messages to Baba. It works straight away; cloudflare_remove_path takes it off again.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    isError: false,
  };
}

async function removePath(api: CloudflareApi, conn: CloudflareConnection, ctx: AppContext, input: Input): Promise<Result> {
  if (!canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can change where a website is shown.", isError: true };
  const worker = workerName(str(input, "site_name"));
  const mount = siteMount(str(input, "domain"), str(input, "path") || undefined);
  const where = mountUrl(mount);
  const zone = await api.findZone(mount.host, conn.config.accountId);
  if (!zone) return { text: `${apexOf(mount.host)} isn't in this Cloudflare account, so nothing was changed.`, isError: false };
  const patterns = mountPatterns(mount);
  const mine = (await api.workerRoutes(zone.id)).filter((r) => patterns.includes(r.pattern) && r.script === worker);
  for (const r of mine) await api.deleteWorkerRoute(zone.id, r.id);
  const record = (conn.config.deployments ?? []).find((d) => d.worker === worker);
  if (record) await remember(ctx.workspace.id, conn, { ...record, history: [], mounts: (record.mounts ?? []).filter((m) => !sameMount(m, mount)) });
  if (!mine.length) return { text: `${where} wasn't sent to the Cloudflare site "${worker}", so nothing was changed.`, isError: false };
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "integration.cloudflare_path_removed",
    targetType: "cloudflare_worker",
    targetId: worker,
    details: { address: where, routes: mine.map((r) => r.pattern) },
  });
  return {
    text: `${where} no longer shows the site "${worker}"; it now shows whatever ${mount.host} shows for other paths. The site's other addresses are unchanged. DNS records were left as they are (including Cloudflare's placeholder record, if Baba added one: it can be removed in Cloudflare's DNS page if nothing else uses ${mount.host}).`,
    isError: false,
  };
}

/** Whether https://<host> answers (any HTTP status counts), in a few words. Never throws. */
let publicOnly: ReturnType<typeof publicOnlyAgent> | null = null;

export async function checkAddress(host: string, timeoutMs = 10_000): Promise<{ ok: boolean; text: string }> {
  // Only public addresses on the normal port (checked again after DNS), and never Baba's own
  const name = host.split("/")[0];
  if (!/^[a-z0-9.-]+$/i.test(name) || isBabaHost(name)) return { ok: false, text: "isn't an address Baba checks" };
  publicOnly ??= publicOnlyAgent({ requestMs: timeoutMs });
  return undiciFetch(`https://${host}/`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(timeoutMs), dispatcher: publicOnly })
    .then((r) => ({ ok: true, text: `answers with ${r.status}${r.status >= 300 && r.status < 400 ? ` (redirect to ${r.headers.get("location") ?? "?"})` : ""}` }))
    .catch((e: unknown) => ({ ok: false, text: `doesn't answer yet (${e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : "no answer"})` }));
}

async function checkDomain(api: CloudflareApi, conn: CloudflareConnection, input: Input): Promise<Result> {
  // A path of a domain (6wix.com/ab): its Worker routes, and whether that address answers
  const given = str(input, "domain").replace(/^https?:\/\//i, "");
  if (str(input, "path") || /\/[^/]/.test(given)) return checkPath(api, conn, siteMount(given, str(input, "path") || undefined));
  const host = cloudflareDomain(str(input, "domain"));
  const zone = await api.findZone(host, conn.config.accountId);
  if (!zone) return { text: `${apexOf(host)} isn't in this Cloudflare account (cloudflare_add_domain with add_to_cloudflare: true adds it).`, isError: false };
  if (zone.status !== "active") return { text: nameserverText(zone), isError: false };
  const [domain] = await api.workerDomains(conn.config.accountId, { hostname: host });
  const check = await checkAddress(host);
  const answer = check.ok ? check.text : `${check.text}: the certificate may still be on its way, which can take up to 15 minutes`;
  return {
    text: [
      `${zone.name}: active (DNS run by Cloudflare).`,
      domain ? `${host} is connected to the Cloudflare site "${domain.service}".` : `${host} isn't connected to a Cloudflare site (cloudflare_add_domain connects it).`,
      `https://${host} ${answer}.`,
    ].join("\n"),
    isError: false,
  };
}

async function checkPath(api: CloudflareApi, conn: CloudflareConnection, mount: SiteMount): Promise<Result> {
  const zone = await api.findZone(mount.host, conn.config.accountId);
  if (!zone) return { text: `${apexOf(mount.host)} isn't in this Cloudflare account, so Baba can't show a site at ${mount.host}${mount.path} there.`, isError: false };
  if (zone.status !== "active") return { text: nameserverText(zone), isError: false };
  const patterns = mountPatterns(mount);
  const routes = (await api.workerRoutes(zone.id)).filter((r) => patterns.includes(r.pattern));
  const check = await checkAddress(`${mount.host}${mount.path}`);
  const sites = [...new Set(routes.map((r) => r.script).filter(Boolean))];
  return {
    text: [
      `${zone.name}: active (DNS run by Cloudflare).`,
      routes.length
        ? `${mount.host}${mount.path} is sent to ${sites.length ? sites.map((w) => `the Cloudflare site "${w}"`).join(" and ") : "no Worker (an exception someone set up)"} by the Worker route${routes.length === 1 ? "" : "s"} ${routes.map((r) => r.pattern).join(" and ")}${routes.length < patterns.length ? ` (only part of it: ${patterns.filter((p) => !routes.some((r) => r.pattern === p)).join(", ")} is missing; cloudflare_add_path again fixes that)` : ""}.`
        : `No Worker route for ${mount.host}${mount.path}: it isn't set up (cloudflare_add_path does that).`,
      `${mountUrl(mount)} ${check.text}${check.ok ? " (checked from Baba's server just now)" : ""}.`,
    ].join("\n"),
    isError: false,
  };
}

async function dnsRecords(api: CloudflareApi, conn: CloudflareConnection, input: Input): Promise<Result> {
  const host = cloudflareDomain(str(input, "domain"));
  const zone = await api.findZone(host, conn.config.accountId);
  if (!zone) return { text: `${apexOf(host)} isn't in this Cloudflare account.`, isError: false };
  const records = await api.dnsRecords(zone.id);
  return { text: `${zone.name} (${zone.status}${zone.status === "active" ? "" : `; nameservers to switch to: ${zone.nameServers.join(", ")}`}), ${records.length} record${records.length === 1 ? "" : "s"}:\n${recordsText(records, 120)}`, isError: false };
}
