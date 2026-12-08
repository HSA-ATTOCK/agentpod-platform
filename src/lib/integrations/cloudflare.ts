import "server-only";
import { canManage, type AppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { rateLimitedShared } from "@/lib/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { CloudflareDeployEntry, CloudflareHosting } from "@/lib/sites/website-model";
import type { Json } from "@/types/database";
import {
  apexOf,
  CloudflareError,
  cloudflareDomain,
  conflictingRecords,
  createCloudflareApi,
  recordsText,
  TOKEN_HELP,
  workerName,
  wwwPartner,
  type CloudflareAccount,
  type CloudflareApi,
  type CloudflareDnsRecord,
  type CloudflareZone,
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
 * Deploying and changing a domain need a person's approval.
 */

export const CLOUDFLARE_PROVIDER = "cloudflare";

/** `origins`: a Baba website's addresses on Cloudflare (workers.dev, own domains), for its forms. */
type DeploymentRecord = { worker: string; url: string; at: string; siteId?: string; origins: string[]; version?: number; history?: CloudflareDeployEntry[] };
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
  const { data: cred } = await db.from("integration_credentials").select("secret_enc").eq("integration_id", row.id).maybeSingle();
  if (!cred) return null;
  return { id: row.id, config: row.config as unknown as CloudflareConfig, token: decrypt(cred.secret_enc) };
}

/** What the Integrations page and the chat card show (never the token). */
export async function cloudflareSummary(workspaceId: string) {
  const conn = await cloudflareConnection(workspaceId).catch(() => null);
  if (!conn) return null;
  const { accountId, accountName, accounts, subdomain, deployments = [], connectedAt } = conn.config;
  return { accountId, accountName, accounts, subdomain, connectedAt, deployments: deployments.slice(0, 10).map((d) => ({ worker: d.worker, url: d.url, at: d.at, domains: d.origins.filter((o) => !o.endsWith(".workers.dev")) })) };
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
    return [...new Set(deployments.filter((d) => d.siteId === siteId).flatMap((d) => d.origins))];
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
        return {
          siteId: d.siteId,
          worker: d.worker,
          urls: [...all.filter((o) => !o.endsWith(".workers.dev")), ...all.filter((o) => o.endsWith(".workers.dev"))],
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
export const CLOUDFLARE_TOOL_NAMES = new Set(["cloudflare_status", "cloudflare_deploy", "cloudflare_add_domain", "cloudflare_check_domain", "cloudflare_dns_records"]);
export const CLOUDFLARE_NEEDS_APPROVAL = new Set(["cloudflare_deploy", "cloudflare_add_domain"]);
export const CLOUDFLARE_CARD_TOOLS = new Set(["cloudflare_connect"]);
/** Approved tools that can take a while: they finish after the approval click has been answered. */
export const CLOUDFLARE_LONG_RUNNING = new Set(["cloudflare_deploy"]);

export const CLOUDFLARE_LABELS: Record<string, string> = {
  cloudflare_connect: "Asking you to connect Cloudflare",
  cloudflare_status: "Checking your Cloudflare account",
  cloudflare_deploy: "Putting it on Cloudflare",
  cloudflare_add_domain: "Connecting your domain on Cloudflare",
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
  try {
    switch (name) {
      case "cloudflare_status":
        return { text: await statusText(api, conn), isError: false };
      case "cloudflare_deploy":
        return await deploy(conn, ctx, input, scope.conversationId ?? null);
      case "cloudflare_add_domain":
        return await addDomain(api, conn, ctx, input);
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
          .map((d) => `- ${d.worker}: ${d.origins.join(", ") || d.url} (${d.at.slice(0, 10)}${d.siteId ? `, Baba site ${d.siteId}` : ""})`)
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
    result = await api.deployStatic(accountId, worker, built.files);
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

/** Whether https://<host> answers (any HTTP status counts), in a few words. Never throws. */
export async function checkAddress(host: string, timeoutMs = 10_000): Promise<{ ok: boolean; text: string }> {
  return fetch(`https://${host}/`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) })
    .then((r) => ({ ok: true, text: `answers with ${r.status}${r.status >= 300 && r.status < 400 ? ` (redirect to ${r.headers.get("location") ?? "?"})` : ""}` }))
    .catch((e: unknown) => ({ ok: false, text: `doesn't answer yet (${e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : "no answer"})` }));
}

async function checkDomain(api: CloudflareApi, conn: CloudflareConnection, input: Input): Promise<Result> {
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

async function dnsRecords(api: CloudflareApi, conn: CloudflareConnection, input: Input): Promise<Result> {
  const host = cloudflareDomain(str(input, "domain"));
  const zone = await api.findZone(host, conn.config.accountId);
  if (!zone) return { text: `${apexOf(host)} isn't in this Cloudflare account.`, isError: false };
  const records = await api.dnsRecords(zone.id);
  return { text: `${zone.name} (${zone.status}${zone.status === "active" ? "" : `; nameservers to switch to: ${zone.nameServers.join(", ")}`}), ${records.length} record${records.length === 1 ? "" : "s"}:\n${recordsText(records, 120)}`, isError: false };
}
