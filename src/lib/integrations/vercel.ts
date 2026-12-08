import "server-only";
import { canManage, type AppContext } from "@/lib/data/context";
import { findSessionFile, getClaude } from "@/lib/baba/server";
import { serverOrigin } from "@/lib/origin";
import { audit } from "@/lib/platform/account";
import { rateLimitedShared } from "@/lib/rate-limit";
import { fillPlaceholders, FORM_ENDPOINT_TOKEN, hasPlaceholders } from "@/lib/sites/placeholders";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { DeployProgress } from "@/types/chat";
import type { Json } from "@/types/database";
import { decrypt, encrypt } from "./crypto";
import {
  createVercelApi,
  ENV_KEY,
  cleanDomain,
  domainAddedText,
  domainCheckText,
  projectName,
  publicUrl,
  readSourceZip,
  runDeployment,
  VercelError,
  vercelSiteOrigins,
  withStaticConfig,
  type DeployFile,
  type FrameworkChoice,
  type VercelApi,
  type VercelTeam,
  vercelEnvRequest,
} from "./vercel-api";
export { vercelEnvRequest };

/**
 * Vercel connection: the workspace pastes a Vercel access token into Baba's secure box (never the chat).
 * It's encrypted in integration_credentials and only used by this server, for api.vercel.com.
 * Baba can then put websites and apps on the workspace's own Vercel account:
 * - a website Baba already previewed (site_id): its files, with Baba's placeholders filled in, so
 *   forms keep arriving in Baba;
 * - an app's source (an "-app-source.zip" from the conversation): Vercel installs and builds it,
 *   with settings (API keys, database address) entered through the secure settings box.
 * Deploying and adding a domain need a person's approval (an owner or admin can trust deploys of
 * one project for a while: lib/baba/trusted-actions).
 */

export const VERCEL_PROVIDER = "vercel";

/** `origins`: the addresses a Baba website has on Vercel (e.g. https://acme.vercel.app, its own domain), for its forms. */
type DeploymentRecord = { project: string; url: string; id: string; at: string; siteId?: string; production: boolean; origins?: string[] };
export type VercelConfig = {
  username: string;
  email: string;
  teamId: string | null;
  teamName: string | null;
  teams: VercelTeam[];
  deployments?: DeploymentRecord[];
};

export type VercelConnection = { id: string; config: VercelConfig; token: string };

/** Overridable in tests and for a self-hosted API proxy. */
const apiBase = () => process.env.VERCEL_API_URL || undefined;
export const apiFor = (conn: { token: string; config: { teamId: string | null } }): VercelApi => createVercelApi(conn.token, conn.config.teamId, { baseUrl: apiBase() });

export async function vercelConnection(workspaceId: string): Promise<VercelConnection | null> {
  const db = getSupabaseAdmin();
  const { data: row } = await db
    .from("integrations")
    .select("id, config")
    .eq("workspace_id", workspaceId)
    .eq("provider", VERCEL_PROVIDER)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row) return null;
  const { data: cred } = await db.from("integration_credentials").select("secret_enc").eq("integration_id", row.id).maybeSingle();
  if (!cred) return null;
  return { id: row.id, config: row.config as unknown as VercelConfig, token: decrypt(cred.secret_enc) };
}

/** What the Integrations page and the chat card show (never the token). */
export async function vercelSummary(workspaceId: string) {
  const conn = await vercelConnection(workspaceId).catch(() => null);
  if (!conn) return null;
  const { username, email, teamId, teamName, teams, deployments = [] } = conn.config;
  return { username, email, teamId, teamName, teams, deployments: deployments.slice(0, 10) };
}

/**
 * The addresses a Baba website has on the workspace's Vercel account (its .vercel.app address, its own
 * domain), as origins like "https://acme.vercel.app". The form endpoint uses them to send visitors back
 * to the address they came from. Never throws: on a problem the list is just empty.
 */
export async function vercelOriginsForSite(workspaceId: string, siteId: string) {
  try {
    const { data } = await getSupabaseAdmin()
      .from("integrations")
      .select("config")
      .eq("workspace_id", workspaceId)
      .eq("provider", VERCEL_PROVIDER)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return vercelSiteOrigins((data?.config as unknown as VercelConfig | null)?.deployments, siteId);
  } catch {
    return [];
  }
}

export function cleanToken(raw: string) {
  const token = raw.trim().replace(/^Bearer\s+/i, "");
  if (token.length < 10 || token.length > 500 || /\s/.test(token)) throw new Error("That doesn't look like a Vercel token. Copy the whole token from vercel.com/account/tokens.");
  return token;
}

/**
 * Checks the token with Vercel, then saves it (replacing any earlier Vercel connection).
 * Team: the one asked for, else the account's default team, else the personal account.
 */
export async function connectVercel(input: { ctx: AppContext; token: string; teamId?: string | null }) {
  const token = cleanToken(input.token);
  const plain = createVercelApi(token, null, { baseUrl: apiBase() });
  const user = await plain.user();
  const teams = await plain.teams().catch(() => [] as VercelTeam[]);
  const wanted = input.teamId === undefined ? user.defaultTeamId : input.teamId;
  const team = wanted ? teams.find((t) => t.id === wanted) ?? null : null;
  if (input.teamId && !team) throw new Error("This token can't reach that Vercel team. Create the token while that team is selected, or pick another team.");
  // A token limited to one team can't list projects elsewhere: check the chosen scope works
  await createVercelApi(token, team?.id ?? null, { baseUrl: apiBase() }).projects(1);

  const config: VercelConfig = { username: user.username, email: user.email, teamId: team?.id ?? null, teamName: team?.name ?? null, teams };
  const db = getSupabaseAdmin();
  await db.from("integrations").delete().eq("workspace_id", input.ctx.workspace.id).eq("provider", VERCEL_PROVIDER);
  const { data: row, error } = await db
    .from("integrations")
    .insert({
      workspace_id: input.ctx.workspace.id,
      provider: VERCEL_PROVIDER,
      label: user.username || "Vercel",
      account_email: user.email || null,
      status: "connected",
      connected_by: input.ctx.user.id,
      config: config as unknown as Json,
    })
    .select("id")
    .single();
  if (error || !row) {
    if (/quota|limit/i.test(error?.message ?? "")) throw new Error("Your plan's limit on connected tools is reached. Remove one on the Integrations page, or upgrade.");
    throw new Error(`Couldn't save the Vercel connection: ${error?.message ?? "unknown error"}`);
  }
  const { error: credError } = await db
    .from("integration_credentials")
    .upsert({ integration_id: row.id, workspace_id: input.ctx.workspace.id, secret_enc: encrypt(token), updated_at: new Date().toISOString() });
  if (credError) {
    await db.from("integrations").delete().eq("id", row.id);
    throw new Error(`Couldn't save the Vercel token: ${credError.message}`);
  }
  await audit({
    actorId: input.ctx.user.id,
    actorEmail: input.ctx.user.email,
    workspaceId: input.ctx.workspace.id,
    action: "integration.vercel_connected",
    targetType: "integration",
    targetId: row.id,
    details: { username: user.username, team: team?.slug ?? null },
  });
  return { username: user.username, teamId: config.teamId, teamName: config.teamName, teams };
}

export async function setVercelTeam(ctx: AppContext, teamId: string | null) {
  const conn = await vercelConnection(ctx.workspace.id);
  if (!conn) throw new Error("Vercel isn't connected.");
  const team = teamId ? conn.config.teams.find((t) => t.id === teamId) : null;
  if (teamId && !team) throw new Error("That team isn't available to this token.");
  await createVercelApi(conn.token, team?.id ?? null, { baseUrl: apiBase() }).projects(1);
  const config: VercelConfig = { ...conn.config, teamId: team?.id ?? null, teamName: team?.name ?? null };
  await getSupabaseAdmin().from("integrations").update({ config: config as unknown as Json }).eq("id", conn.id);
  return { teamId: config.teamId, teamName: config.teamName };
}

export async function disconnectVercel(ctx: AppContext) {
  await getSupabaseAdmin().from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", VERCEL_PROVIDER);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.vercel_disconnected" });
}

/** Saves settings from the secure box as encrypted environment variables (creates the project if needed). */
export async function saveVercelEnv(ctx: AppContext, input: { project: string; vars: { key: string; value: string }[] }) {
  const conn = await vercelConnection(ctx.workspace.id);
  if (!conn) throw new Error("Vercel isn't connected. Connect it first.");
  const project = projectName(input.project);
  const vars = input.vars
    .map((v) => ({ key: v.key.trim(), value: v.value }))
    .filter((v) => v.value.trim() !== "");
  if (!vars.length) throw new Error("Fill in at least one setting.");
  if (vars.length > 60) throw new Error("Too many settings at once (60 at most).");
  for (const v of vars) {
    if (!ENV_KEY.test(v.key)) throw new Error(`"${v.key}" isn't a valid setting name (letters, numbers and _ only).`);
    if (v.value.length > 64 * 1024) throw new Error(`The value for ${v.key} is too long.`);
  }
  const api = apiFor(conn);
  // No framework yet: Vercel works it out on the first build
  await api.ensureProject(project);
  await api.setEnv(project, vars);
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "integration.vercel_env_saved",
    targetType: "vercel_project",
    targetId: project,
    details: { keys: vars.map((v) => v.key) },
  });
  return { project, keys: vars.map((v) => v.key) };
}

// ---- Tools Baba calls ----

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

/** Tools answered here (the two card tools, vercel_connect and vercel_request_env, are shown by custom-tools.ts). */
export const VERCEL_TOOL_NAMES = new Set(["vercel_status", "vercel_deploy", "vercel_deployment_status", "vercel_add_domain", "vercel_check_domain"]);
export const VERCEL_NEEDS_APPROVAL = new Set(["vercel_deploy", "vercel_add_domain"]);
/** Tools that show a secure card in the chat instead of running here. */
export const VERCEL_CARD_TOOLS = new Set(["vercel_connect", "vercel_request_env"]);

/** Approved tools that take minutes: they finish after the approval click has been answered. */
export const VERCEL_LONG_RUNNING = new Set(["vercel_deploy"]);

export const VERCEL_LABELS: Record<string, string> = {
  vercel_connect: "Asking you to connect Vercel",
  vercel_request_env: "Asking you for the app's settings (secure box)",
  vercel_status: "Checking your Vercel account",
  vercel_deploy: "Putting it on Vercel",
  vercel_deployment_status: "Checking the Vercel deployment",
  vercel_add_domain: "Adding your domain on Vercel",
  vercel_check_domain: "Checking your domain on Vercel",
};

export function vercelApprovalSummary(name: string, input: Input) {
  const project = str(input, "project_name");
  if (name === "vercel_deploy") {
    const what = str(input, "site_id") ? `website ${str(input, "site_id")}` : str(input, "zip_file_name") || "the app";
    return `Put ${what} on your Vercel account as project "${project}"${input.production === false ? " (test address only)" : " (live address)"}`;
  }
  if (name === "vercel_add_domain") return `Connect ${str(input, "domain")} to the Vercel project "${project}"`;
  return name;
}

const NOT_CONNECTED =
  "Vercel isn't connected to this workspace yet. Call vercel_connect: it shows a secure box in the chat for the user's Vercel token (made at vercel.com/account/tokens). Then try again.";

function explain(error: unknown) {
  if (error instanceof VercelError) return error.message;
  return error instanceof Error ? error.message : "Something went wrong talking to Vercel.";
}

/** onProgress: a deploy's progress, for the chat's live deploy card. */
type Scope = { ctx: AppContext; sessionId: string; conversationId: string; onProgress?: (progress: DeployProgress) => void };

export async function runVercelTool(name: string, input: Input, scope: Scope): Promise<Result> {
  const { ctx } = scope;
  const conn = await vercelConnection(ctx.workspace.id);
  if (!conn) return { text: NOT_CONNECTED, isError: true };
  const api = apiFor(conn);
  try {
    switch (name) {
      case "vercel_status":
        return { text: await statusText(api, conn), isError: false };
      case "vercel_deploy":
        return await deploy(api, conn, input, scope);
      case "vercel_deployment_status":
        return await deploymentStatus(api, str(input, "deployment_id"));
      case "vercel_add_domain":
        return await addDomain(api, conn, ctx, input);
      case "vercel_check_domain":
        return await checkDomain(api, input);
      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  } catch (error) {
    return { text: explain(error), isError: true };
  }
}

async function statusText(api: VercelApi, conn: VercelConnection) {
  const { username, teamName, teams } = conn.config;
  const projects = await api.projects(20);
  const lines = [
    `Connected to Vercel as ${username}${teamName ? `, deploying to the team "${teamName}"` : " (personal account)"}.`,
    teams.length > 1 || (teams.length === 1 && !conn.config.teamId) ? `Other scopes the token can use (changed on the Integrations page): ${teams.map((t) => t.name).join(", ")}${conn.config.teamId ? ", personal account" : ""}.` : "",
    projects.length
      ? `Projects (newest first):\n${projects.map((p) => `- ${p.name}${p.framework ? ` (${p.framework})` : ""}${p.productionDomains.length ? `: ${p.productionDomains.map((d) => `https://${d}`).join(", ")}` : ""}`).join("\n")}`
      : "No projects yet.",
    conn.config.deployments?.length
      ? `Put there by Baba recently:\n${conn.config.deployments
          .slice(0, 8)
          .map((d) => `- ${d.project}: ${d.url} (${d.production ? "live" : "test address"}, ${d.at.slice(0, 10)}${d.siteId ? `, Baba site ${d.siteId}` : ""})`)
          .join("\n")}`
      : "",
  ];
  return lines.filter(Boolean).join("\n\n");
}

/** A website Baba published as a preview: its current files with the placeholders filled in for the Vercel address. */
async function siteFiles(ctx: AppContext, siteId: string, siteUrl: string) {
  const built = await babaSiteFiles(ctx, siteId, siteUrl);
  return { ...built, files: withStaticConfig(built.files) };
}

/**
 * A website Baba published as a preview, for another host (Vercel, Cloudflare): its current version's
 * files, with the placeholders filled in for its address there (forms keep sending to Baba).
 */
/** A Baba website's files, ready to host: its newest version, or `version` (an earlier one, to roll back). */
export async function babaSiteFiles(ctx: AppContext, siteId: string, siteUrl: string, version?: number) {
  const db = getSupabaseAdmin();
  const { data: site } = await db.from("sites").select("id, slug, name, current_version").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!site) throw new Error("That website wasn't found in this workspace. Use site_list for the right site_id (publish a preview first with site_publish_preview).");
  const { data: ver } = await db.from("site_versions").select("version, files").eq("site_id", site.id).eq("version", version ?? site.current_version ?? -1).maybeSingle();
  if (!ver) throw new Error(version !== undefined ? `Version ${version} of that website isn't saved any more.` : "That website has no published version yet. Publish its preview first with site_publish_preview.");
  const formEndpoint = `${serverOrigin()}/api/forms/${site.slug}`;
  const files: DeployFile[] = [];
  for (const path of (ver.files as string[]) ?? []) {
    const { data } = await db.storage.from("sites").download(`${site.id}/v${ver.version}/${path}`);
    if (!data) throw new Error(`File ${path} is missing from version ${ver.version}. Publish the preview again, then retry.`);
    const bytes = hasPlaceholders(path)
      ? new TextEncoder().encode(fillPlaceholders(await data.text(), { basePath: "", formEndpoint, siteUrl }))
      : new Uint8Array(await data.arrayBuffer());
    files.push({ path, bytes });
  }
  return { files, site, version: ver.version as number };
}

/** What a deploy is made from: a Baba website's current version, or an app's source zip from a chat. */
export type DeploySource =
  | { kind: "site"; siteId: string }
  /** The newest file with this name in these sessions (searched in the order given). */
  | { kind: "zip"; zipName: string; sessionIds: string[] };

type Prepared = {
  files: DeployFile[];
  framework: FrameworkChoice;
  notes: string[];
  site: { id: string; name: string } | null;
  siteVersion: number | null;
  zipName: string | null;
  /** The site's addresses on Vercel, saved with the deployment so its forms send visitors back there. */
  siteAddresses: string[];
};

/** Gets the files for a deploy. Throws DeployInputError with a message for Baba (or the page) when it can't. */
export class DeployInputError extends Error {}

export async function prepareDeploy(api: VercelApi, ctx: AppContext, project: string, source: DeploySource): Promise<Prepared> {
  const notes: string[] = [];
  if (source.kind === "site") {
    // The address it will have, for the sitemap and share links: the project's own domain if it has one
    const existing = await api.project(project);
    const aliases = existing?.targets?.production?.alias ?? [];
    const domain = aliases.find((a) => !a.endsWith(".vercel.app")) ?? aliases[0] ?? `${project}.vercel.app`;
    let built: Awaited<ReturnType<typeof siteFiles>>;
    try {
      built = await siteFiles(ctx, source.siteId, `https://${domain}`);
    } catch (error) {
      throw new DeployInputError(error instanceof Error ? error.message : "That website couldn't be read.");
    }
    notes.push(`Website "${built.site.name}" version ${built.version}; its forms still send messages to Baba (Websites page).`);
    return {
      files: built.files,
      framework: "static",
      notes,
      site: built.site,
      siteVersion: built.version,
      zipName: null,
      siteAddresses: [`https://${domain}`, ...aliases.map((a) => `https://${a}`)],
    };
  }

  const zipName = source.zipName.split("/").pop() ?? "";
  if (!zipName.toLowerCase().endsWith(".zip")) throw new DeployInputError("zip_file_name must be a .zip in /mnt/session/outputs/ (e.g. acme-app-source.zip).");
  let file: Awaited<ReturnType<typeof findSessionFile>>["file"];
  const zips = new Set<string>();
  for (const sessionId of source.sessionIds) {
    const found = await findSessionFile(sessionId, zipName);
    found.files.filter((f) => f.filename.endsWith(".zip")).forEach((f) => zips.add(f.filename));
    if (found.file) {
      file = found.file;
      break;
    }
  }
  if (!file) throw new DeployInputError(`No file called "${zipName}" in this conversation's outputs. Zips there: ${[...zips].join(", ") || "none"}.`);
  if (file.expires_at && Date.parse(file.expires_at) <= Date.now()) {
    throw new DeployInputError(`"${zipName}" has expired (Baba keeps the files it makes for 30 days). Ask Baba to make it again.`);
  }
  let zip: Uint8Array;
  try {
    const download = await getClaude().beta.files.download(file.id);
    zip = new Uint8Array(await download.arrayBuffer());
  } catch (error) {
    console.error("[vercel] zip download", error instanceof Error ? error.message : error);
    throw new DeployInputError(`Couldn't download "${zipName}" just now. Try again in a minute; if it keeps failing, ask Baba in the chat to make it again.`);
  }
  let read: ReturnType<typeof readSourceZip>;
  try {
    read = readSourceZip(zip);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("No package.json")) {
      throw new DeployInputError(
        "That zip has no package.json, so it's a finished static site, not an app's source. Publish it with site_publish_preview first, then call vercel_deploy with the site_id it returns (so its forms keep working).",
      );
    }
    throw error;
  }
  if (read.files.some((f) => hasPlaceholders(f.path) && new TextDecoder().decode(f.bytes).includes(FORM_ENDPOINT_TOKEN))) {
    notes.push(`The app still contains ${FORM_ENDPOINT_TOKEN}: those forms won't work on Vercel. Replace it with the app's own form handling.`);
  }
  if (read.skippedSecrets.length) {
    notes.push(`Left out ${read.skippedSecrets.join(", ")} (secrets never get uploaded). If the app needs those settings, ask for them with vercel_request_env.`);
  }
  return { files: read.files, framework: read.framework, notes, site: null, siteVersion: null, zipName, siteAddresses: [] };
}

export type DeployRecordInput = {
  project: string;
  production: boolean;
  deploymentId: string;
  url: string;
  status: "building" | "ready" | "failed" | "canceled" | "timeout";
  source: "site" | "zip" | "rebuild" | "rollback";
  site?: { id: string } | null;
  siteVersion?: number | null;
  zipName?: string | null;
  conversationId?: string | null;
  siteAddresses?: string[];
  error?: string | null;
  /** Files uploaded (for the change log). */
  fileCount?: number;
};

/**
 * Remembers a deploy: in Baba's deploy history (the Websites page), in the connection's recent list
 * (vercel_status, the Integrations page and a website's forms, once it's ready) and in the change log.
 * Returns the history row's id (null if the history isn't set up yet). Never throws.
 */
export async function recordDeploy(ctx: AppContext, conn: VercelConnection, input: DeployRecordInput): Promise<string | null> {
  const db = getSupabaseAdmin();
  let rowId: string | null = null;
  try {
    const { data, error } = await db
      .from("vercel_deploys")
      .insert({
        workspace_id: ctx.workspace.id,
        project: input.project,
        deployment_id: input.deploymentId,
        url: input.url,
        production: input.production,
        status: input.status,
        source: input.source,
        site_id: input.site?.id ?? null,
        site_version: input.siteVersion ?? null,
        zip_name: input.zipName ?? null,
        conversation_id: input.conversationId ?? null,
        created_by: ctx.user.id,
        finished_at: input.status === "building" ? null : new Date().toISOString(),
        error: input.error?.slice(0, 2000) ?? null,
      })
      .select("id")
      .single();
    if (error) {
      if (!/does not exist|schema cache/i.test(error.message)) console.error("[vercel] history", error.message);
    } else rowId = data.id;
  } catch (error) {
    console.error("[vercel] history", error instanceof Error ? error.message : error);
  }
  if (input.status === "ready" || input.status === "building") await rememberDeployment(ctx.workspace.id, conn, input).catch((e) => console.error("[vercel] remember", e instanceof Error ? e.message : e));
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: input.source === "rollback" ? "integration.vercel_rolled_back" : "integration.vercel_deployed",
    targetType: "vercel_project",
    targetId: input.project,
    details: {
      url: input.url,
      deploymentId: input.deploymentId,
      production: input.production,
      status: input.status,
      source: input.source,
      ...(input.fileCount !== undefined ? { files: input.fileCount } : {}),
      siteId: input.site?.id ?? null,
      ...(input.zipName ? { zip: input.zipName } : {}),
    },
  });
  return rowId;
}

/** Updates a history row once the deploy has finished. Never throws. */
export async function finishDeployRecord(rowId: string | null, status: DeployRecordInput["status"], url: string, error?: string | null) {
  if (!rowId) return;
  const { error: dbError } = await getSupabaseAdmin()
    .from("vercel_deploys")
    .update({ status, url, finished_at: new Date().toISOString(), error: error?.slice(0, 2000) ?? null })
    .eq("id", rowId);
  if (dbError) console.error("[vercel] history update", dbError.message);
}

/**
 * The connection's recent list (the latest 20, one per project and target). A website keeps the
 * addresses it had before on this project (e.g. an own domain added since).
 */
async function rememberDeployment(workspaceId: string, conn: VercelConnection, input: DeployRecordInput) {
  // Read again: another deploy may have finished since the connection was loaded
  const fresh = (await vercelConnection(workspaceId).catch(() => null)) ?? conn;
  const config = fresh.config;
  // A rebuild or rollback of a Baba website's project stays that website's (its forms need its addresses)
  const previous = (config.deployments ?? []).find((d) => d.project === input.project && d.production === input.production);
  const babaSiteId = input.site?.id ?? (input.source === "rebuild" || input.source === "rollback" ? previous?.siteId : undefined);
  const earlier = babaSiteId ? (config.deployments ?? []).filter((d) => d.project === input.project && d.siteId === babaSiteId).flatMap((d) => d.origins ?? []) : [];
  const origins = babaSiteId ? vercelSiteOrigins([{ siteId: babaSiteId, url: input.url, origins: [...(input.siteAddresses ?? []), ...earlier] }], babaSiteId) : [];
  const record: DeploymentRecord = {
    project: input.project,
    url: input.url,
    id: input.deploymentId,
    at: new Date().toISOString(),
    production: input.production,
    ...(babaSiteId ? { siteId: babaSiteId, origins } : {}),
  };
  const deployments = [record, ...(config.deployments ?? []).filter((d) => d.project !== input.project || d.production !== input.production)].slice(0, 20);
  await getSupabaseAdmin()
    .from("integrations")
    .update({ config: { ...config, deployments } as unknown as Json })
    .eq("id", fresh.id);
}

async function deploy(api: VercelApi, conn: VercelConnection, input: Input, scope: Scope): Promise<Result> {
  const { ctx } = scope;
  if (!canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can put websites on Vercel.", isError: true };
  const wait = await rateLimitedShared(`vercel-deploy:${ctx.workspace.id}`, 30, 60 * 60_000);
  if (wait) return { text: `Too many Vercel deployments this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, isError: true };

  const project = projectName(str(input, "project_name") || str(input, "site_name") || "baba-site");
  const production = input.production !== false;
  const startedAt = Date.now();
  scope.onProgress?.({ phase: "preparing", project, production, startedAt, updatedAt: startedAt, lines: [] });
  const siteId = str(input, "site_id");
  const zipName = str(input, "zip_file_name");
  if (!siteId && !zipName) {
    return { text: "Give site_id (a website Baba published as a preview) or zip_file_name (an app's source zip in /mnt/session/outputs/).", isError: true };
  }
  let prepared: Prepared;
  try {
    prepared = await prepareDeploy(api, ctx, project, siteId ? { kind: "site", siteId } : { kind: "zip", zipName, sessionIds: [scope.sessionId] });
  } catch (error) {
    if (error instanceof DeployInputError) return { text: error.message, isError: true };
    throw error;
  }

  const run = await runDeployment(api, {
    project,
    files: prepared.files,
    production,
    framework: prepared.framework,
    meta: { source: "baba", ...(prepared.site ? { babaSiteId: prepared.site.id } : {}) },
    notes: prepared.notes,
    onProgress: scope.onProgress,
    startedAt,
  });
  await recordDeploy(ctx, conn, {
    project,
    production,
    deploymentId: run.deploymentId,
    url: run.url,
    status: run.ready ? "ready" : run.failed ? "failed" : "timeout",
    source: prepared.site ? "site" : "zip",
    site: prepared.site,
    siteVersion: prepared.siteVersion,
    zipName: prepared.zipName,
    conversationId: scope.conversationId,
    siteAddresses: prepared.siteAddresses,
    error: run.ready ? null : run.text,
    fileCount: prepared.files.length,
  });
  if (!run.ready) return { text: run.text, isError: run.failed };
  return { text: run.text, isError: false };
}

async function deploymentStatus(api: VercelApi, id: string): Promise<Result> {
  if (!id) return { text: "Give the deployment_id from vercel_deploy.", isError: true };
  const d = await api.deployment(id);
  const url = publicUrl(d);
  if (d.readyState === "READY") return { text: `Ready at ${url}.`, isError: false };
  if (d.readyState === "ERROR" || d.readyState === "CANCELED") {
    const log = await api.buildLog(id).catch(() => "");
    return { text: `The deployment ${d.readyState === "ERROR" ? "failed" : "was cancelled"}.${d.errorMessage ? ` Vercel says: ${d.errorMessage}` : ""}${log ? `\n\nEnd of the build log:\n${log}` : ""}`, isError: true };
  }
  return { text: `Still ${d.readyState.toLowerCase()} (it'll be at ${url}). Check again in a minute or two.`, isError: false };
}

async function addDomain(api: VercelApi, conn: VercelConnection, ctx: AppContext, input: Input): Promise<Result> {
  if (!canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can connect a domain.", isError: true };
  const project = projectName(str(input, "project_name"));
  const domain = cleanDomain(str(input, "domain"));
  if (!(await api.project(project))) return { text: `There's no Vercel project called "${project}". Deploy it first with vercel_deploy.`, isError: true };
  let added: Awaited<ReturnType<VercelApi["addDomain"]>>;
  try {
    added = await api.addDomain(project, domain);
  } catch (error) {
    if (error instanceof VercelError && (error.status === 409 || /already/i.test(error.message))) {
      added = await api.projectDomain(project, domain).catch(() => {
        throw new Error(`${domain} is already used by another Vercel project or account. Remove it there first (or verify ownership in Vercel), then try again.`);
      });
    } else throw error;
  }
  // A Baba website on this project: save the domain with it, so its forms send visitors back to the domain
  const deployments = conn.config.deployments ?? [];
  if (deployments.some((d) => d.project === project && d.siteId)) {
    const updated = deployments.map((d) => (d.project === project && d.siteId ? { ...d, origins: [...new Set([...(d.origins ?? []), `https://${domain}`])] } : d));
    await getSupabaseAdmin()
      .from("integrations")
      .update({ config: { ...conn.config, deployments: updated } as unknown as Json })
      .eq("id", conn.id);
  }
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.vercel_domain_added", targetType: "vercel_project", targetId: project, details: { domain } });
  return { text: await domainAddedText(api, project, domain, added), isError: false };
}

async function checkDomain(api: VercelApi, input: Input): Promise<Result> {
  const project = projectName(str(input, "project_name"));
  const domain = cleanDomain(str(input, "domain"));
  let info = await api.projectDomain(project, domain);
  if (!info.verified) {
    const verified = await api.verifyDomain(project, domain).catch(() => null);
    if (verified?.verified) info = { ...info, verified: true };
  }
  return { text: await domainCheckText(api, domain, info), isError: false };
}
