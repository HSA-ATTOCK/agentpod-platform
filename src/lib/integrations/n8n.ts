import "server-only";
import { fetch as undiciFetch } from "undici";
import { isBabaHost } from "@/lib/app-host";
import type { AppContext } from "@/lib/data/context";
import { publicOnlyAgent } from "@/lib/net/public-only";
import { audit } from "@/lib/platform/account";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { decrypt, encrypt } from "./crypto";
import { createN8nApi, N8nError, type CredentialSchema, type Execution, type N8nApi } from "./n8n-api";
import { testWorkflow } from "./n8n-test";
import { failedWorkflows, failureReason, latestRealRun, type FailedWorkflow } from "./n8n-watch";
import { explainWorkflow, workflowChanges } from "./n8n-changes";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { safeCopy } from "./n8n-safe";
import { siteFormApprovalText, siteFormTool } from "./n8n-site-forms";
import { buildCatalog, checkWorkflow, findNodes, n8nBaseUrl, nodeDetails, prepareWorkflow, summarizeExecution, type Catalog, type N8nWorkflow } from "./n8n-workflow";
import { credentialSource, withConnectionUse } from "./sharing";

/**
 * n8n connection (the workspace's own n8n: n8n Cloud or self-hosted). The person pastes the n8n
 * address and an n8n API key into Baba's secure box; the key is encrypted in integration_credentials
 * and only used by this server, never shown to the AI. Logins for the apps a workflow uses (n8n
 * "credentials") are typed into a secure form that goes straight to their n8n; Baba only sees names.
 *
 * Reading (workflows, runs, credentials' names, the node list) and checking a draft run straight away.
 * Saving, test runs (the steps really run), switching on or off and deleting wait for a person's OK
 * every time.
 */

export const N8N_PROVIDER = "n8n";
export type N8nConfig = { baseUrl: string; workflows: number; connectedAt: string };

// ---- Talking to the workspace's n8n ----

let publicOnly: ReturnType<typeof publicOnlyAgent> | null = null;
/** Only public internet addresses (checked after DNS on every connection). Tests may allow a local fake outside production. */
function safeFetch(): typeof fetch {
  if (process.env.N8N_ALLOW_PRIVATE === "1" && process.env.NODE_ENV !== "production") return fetch;
  publicOnly ??= publicOnlyAgent({ requestMs: 60_000 });
  const agent = publicOnly;
  return ((url: string | URL | Request, init?: RequestInit) => undiciFetch(String(url), { ...(init as object), dispatcher: agent })) as unknown as typeof fetch;
}

function checkedBase(raw: string) {
  const base = n8nBaseUrl(raw);
  if (isBabaHost(new URL(base).hostname)) throw new Error("That's Baba's own address. Paste your n8n's address.");
  return base;
}

const apiFor = (baseUrl: string, key: string): N8nApi => createN8nApi(baseUrl, key, { fetch: safeFetch(), timeoutMs: 60_000 });
/** For other server code (website forms): the same public-only client, with its own time limit. */
export const n8nApiFor = (baseUrl: string, key: string, timeoutMs: number): N8nApi => createN8nApi(baseUrl, key, { fetch: safeFetch(), timeoutMs });

export async function n8nConnection(workspaceId: string) {
  const db = getSupabaseAdmin();
  const { data: row } = await db.from("integrations").select("id, config").eq("workspace_id", workspaceId).eq("provider", N8N_PROVIDER).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!row) return null;
  const source = await credentialSource(row.id, workspaceId);
  const { data: cred } = await db.from("integration_credentials").select("secret_enc").eq("integration_id", source.id).maybeSingle();
  if (!cred) return null;
  return { id: row.id, config: row.config as unknown as N8nConfig, key: decrypt(cred.secret_enc) };
}

/** What the Integrations page shows (never the key). */
export async function n8nSummary(workspaceId: string) {
  const conn = await withConnectionUse("read", () => n8nConnection(workspaceId)).catch(() => null);
  return conn ? { baseUrl: conn.config.baseUrl, workflows: conn.config.workflows ?? 0, connectedAt: conn.config.connectedAt ?? null } : null;
}

export function cleanN8nKey(raw: string) {
  const key = raw.trim();
  if (key.length < 20 || key.length > 2000 || /\s/.test(key)) throw new Error("That doesn't look like an n8n API key. Copy the whole key n8n showed when you made it (Settings → n8n API).");
  return key;
}

/** Checks the address and key with n8n (by listing workflows), then saves them, replacing an older n8n connection. */
export async function connectN8n(ctx: AppContext, input: { baseUrl: string; key: string }) {
  const baseUrl = checkedBase(input.baseUrl);
  const key = cleanN8nKey(input.key);
  const api = apiFor(baseUrl, key);
  const list = await api.listWorkflows({ limit: 250 });
  const workflows = Array.isArray(list.data) ? list.data : [];
  const config: N8nConfig = { baseUrl, workflows: workflows.length, connectedAt: new Date().toISOString() };
  const db = getSupabaseAdmin();
  await db.from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", N8N_PROVIDER);
  const { data: row, error } = await db
    .from("integrations")
    .insert({ workspace_id: ctx.workspace.id, provider: N8N_PROVIDER, label: `n8n (${new URL(baseUrl).host})`, status: "connected", connected_by: ctx.user.id, config: config as unknown as Json })
    .select("id")
    .single();
  if (error || !row) {
    if (/quota|limit/i.test(error?.message ?? "")) throw new Error("Your plan's limit on connected tools is reached. Remove one on the Integrations page, or upgrade.");
    throw new Error(`Couldn't save the n8n connection: ${error?.message ?? "unknown error"}`);
  }
  const { error: credError } = await db.from("integration_credentials").upsert({ integration_id: row.id, workspace_id: ctx.workspace.id, secret_enc: encrypt(key), updated_at: new Date().toISOString() });
  if (credError) {
    await db.from("integrations").delete().eq("id", row.id);
    throw new Error(`Couldn't save the n8n key: ${credError.message}`);
  }
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.n8n_connected", targetType: "integration", targetId: row.id, details: { host: new URL(baseUrl).host, workflows: workflows.length } });
  return { baseUrl, workflows: workflows.slice(0, 20).map((w) => w.name), total: workflows.length, more: Boolean(list.nextCursor) };
}

export async function disconnectN8n(ctx: AppContext) {
  await getSupabaseAdmin().from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", N8N_PROVIDER);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.n8n_disconnected" });
}

// ---- The node list (cached: it's large and changes only when nodes are installed) ----

const catalogs = new Map<string, { at: number; raw: unknown; catalog: Catalog }>();
async function catalogFor(baseUrl: string, api: N8nApi) {
  const hit = catalogs.get(baseUrl);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit;
  try {
    const raw = await api.nodeTypes();
    const entry = { at: Date.now(), raw, catalog: buildCatalog(raw) };
    if (!entry.catalog.size) return null;
    if (catalogs.size >= 5) catalogs.delete(catalogs.keys().next().value as string);
    catalogs.set(baseUrl, entry);
    return entry;
  } catch {
    return null;
  }
}

// ---- Broken automations (for "Baba noticed" and the briefing) ----

const failureCache = new Map<string, { at: number; list: FailedWorkflow[] }>();

/**
 * Switched-on workflows whose latest run failed in the last `windowMs`, with what went wrong. null
 * when n8n isn't connected. Kept for 5 minutes per workspace, n8n and window, so opening the Ask
 * screen doesn't call n8n every time. Errors from n8n are thrown (callers decide what to show).
 */
export async function n8nFailures(workspaceId: string, windowMs: number): Promise<FailedWorkflow[] | null> {
  const conn = await withConnectionUse("read", () => n8nConnection(workspaceId));
  if (!conn) return null;
  const key = `${workspaceId}|${conn.config.baseUrl}|${windowMs}`;
  const hit = failureCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.list;
  const list = await findFailures(apiFor(conn.config.baseUrl, conn.key), windowMs);
  if (failureCache.size > 500) failureCache.clear();
  failureCache.set(key, { at: Date.now(), list });
  return list;
}

/** Switched-on workflows whose latest run failed in the last `windowMs` (at most 10, reasons for the first 5). */
async function findFailures(api: N8nApi, windowMs: number): Promise<FailedWorkflow[]> {
  const sinceMs = Date.now() - windowMs;
  const [errors, workflows] = await Promise.all([api.listExecutions({ status: "error", limit: 100 }), api.listWorkflows({ limit: 250 })]);
  const candidates = [...new Set(errors.data.map((e) => e.workflowId).filter((id): id is string => Boolean(id)))].slice(0, 10);
  const latest = new Map<string, Execution>();
  await Promise.all(
    candidates.map(async (id) => {
      const newest = latestRealRun((await api.listExecutions({ workflowId: id, limit: 10 }).catch(() => null))?.data ?? []);
      if (newest) latest.set(id, newest);
    }),
  );
  const list = failedWorkflows(errors.data, latest, workflows.data, sinceMs).slice(0, 10);
  await Promise.all(
    list.slice(0, 5).map(async (f) => {
      const execution = await api.getExecution(f.failedRunIds[0]).catch(() => null);
      if (execution) f.reason = failureReason(execution);
    }),
  );
  return list;
}

// ---- Credentials typed into the secure form ----

const SECRET_FIELD = /pass|secret|token|key|private|signature|cert/i;

export type CredentialField = { name: string; label: string; kind: "text" | "secret" | "number" | "boolean" | "choice"; required: boolean; choices?: string[]; hint?: string };

/** The fields of an n8n credential type, for the secure form. OAuth types are signed into in n8n itself. */
export function credentialFields(schema: CredentialSchema): { oauth: boolean; fields: CredentialField[] } {
  const props = schema.properties ?? {};
  const names = Object.keys(props);
  const oauth = names.some((n) => /oauthTokenData|^authUrl$|^accessTokenUrl$/.test(n));
  const required = new Set(schema.required ?? []);
  const fields = names
    .filter((n) => !/oauthTokenData|^authUrl$|^accessTokenUrl$|^scope$|^authQueryParameters$|^authentication$|^grantType$/.test(n))
    .map((name): CredentialField => {
      const p = props[name] ?? {};
      const label = name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
      const hint = typeof p.description === "string" ? p.description.slice(0, 200) : undefined;
      if (Array.isArray(p.enum)) return { name, label, kind: "choice", required: required.has(name), choices: p.enum.map(String), hint };
      if (p.type === "boolean") return { name, label, kind: "boolean", required: required.has(name), hint };
      if (p.type === "number" || p.type === "integer") return { name, label, kind: "number", required: required.has(name), hint };
      return { name, label, kind: SECRET_FIELD.test(name) ? "secret" : "text", required: required.has(name), hint };
    });
  return { oauth, fields };
}

const CRED_TYPE = /^[A-Za-z][A-Za-z0-9]{1,80}$/;

async function connectedApi(ctx: AppContext) {
  const conn = await n8nConnection(ctx.workspace.id);
  if (!conn) throw new Error("n8n isn't connected to this workspace.");
  return { conn, api: apiFor(conn.config.baseUrl, conn.key) };
}

/** What the secure form shows for one credential type. */
export async function n8nCredentialForm(ctx: AppContext, type: string) {
  if (!CRED_TYPE.test(type)) throw new Error("That isn't an n8n credential type.");
  const { conn, api } = await connectedApi(ctx);
  const form = credentialFields(await api.credentialSchema(type));
  return { ...form, credentialsUrl: `${conn.config.baseUrl}/home/credentials` };
}

/** Saves what was typed into the secure form as a credential in their n8n, and tests it where n8n can. */
export async function createN8nCredential(ctx: AppContext, input: { type: string; name: string; data: Record<string, unknown> }) {
  if (!CRED_TYPE.test(input.type)) throw new Error("That isn't an n8n credential type.");
  const name = input.name.trim().slice(0, 128) || input.type;
  const { api } = await connectedApi(ctx);
  const { fields } = credentialFields(await api.credentialSchema(input.type));
  const data: Record<string, unknown> = {};
  for (const f of fields) {
    const v = input.data[f.name];
    if (v === undefined || v === "") {
      if (f.required) throw new Error(`Fill in ${f.label}.`);
      continue;
    }
    data[f.name] = f.kind === "number" ? Number(v) : f.kind === "boolean" ? v === true || v === "true" : String(v).trim();
  }
  const made = await api.createCredential({ name, type: input.type, data });
  // n8n can test many credential types; a failed test removes it so nothing broken is left behind
  const tested = await api.testCredential(made.id).catch((e: unknown) => (e instanceof N8nError && (e.status === 404 || e.status === 405 || e.status === 400) ? null : Promise.reject(e)));
  if (tested?.status === "Error") {
    await api.deleteCredential(made.id).catch(() => undefined);
    throw new Error(`n8n tried these details and they didn't work: ${tested.message || "connection failed"}. Check them and try again.`);
  }
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.n8n_credential_created", targetType: "n8n_credential", targetId: made.id, details: { type: input.type } });
  return { id: made.id, name: made.name, type: input.type, tested: tested?.status === "OK" };
}

// ---- Tools Baba calls ----

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const fail = (text: string): Result => ({ text, isError: true });
const MAX = 30_000;
const cut = (t: string) => (t.length > MAX ? `${t.slice(0, MAX)}\n…[cut off: ask for less with limit, or the next page with cursor]` : t);

export const N8N_TOOL_NAMES = new Set(["n8n_status", "n8n_nodes", "n8n_read", "n8n_check", "n8n_save", "n8n_test", "n8n_publish", "n8n_delete", "n8n_versions", "n8n_site_form"]);
export const N8N_NEEDS_APPROVAL = new Set(["n8n_save", "n8n_test", "n8n_publish", "n8n_delete"]);
/** Every change waits for the person's OK; listing old versions doesn't, putting one back does. */
export const n8nNeedsApproval = (name: string, input: Input) =>
  N8N_NEEDS_APPROVAL.has(name) || (name === "n8n_versions" && input.action === "restore") || (name === "n8n_site_form" && input.action === "link");
/** Changes, for the audit log: everything that waits for approval, and stopping a website's forms going to n8n. */
const n8nChanges = (name: string, input: Input) => n8nNeedsApproval(name, input) || (name === "n8n_site_form" && input.action === "unlink");
export const N8N_CARD_TOOLS = new Set(["n8n_connect", "n8n_credential_request"]);
/** Approved tools that can take a while (a test waits for the run to finish). */
export const N8N_LONG_RUNNING = new Set(["n8n_test"]);

export const N8N_LABELS: Record<string, string> = {
  n8n_connect: "Asking you to connect n8n",
  n8n_credential_request: "Asking you for an app login for n8n",
  n8n_status: "Checking your n8n",
  n8n_nodes: "Looking up n8n's building blocks",
  n8n_read: "Reading your n8n",
  n8n_check: "Checking the workflow before saving",
  n8n_save: "Saving the workflow in n8n",
  n8n_test: "Test-running the workflow in n8n",
  n8n_publish: "Switching the workflow on or off in n8n",
  n8n_delete: "Deleting a workflow in n8n",
  n8n_versions: "Looking at a workflow's earlier versions",
  n8n_site_form: "Sending website forms to n8n",
};

/** The workflow from the tool input: an object, or JSON text of one. */
export function workflowFrom(input: Input): N8nWorkflow | null {
  let raw: unknown = input.workflow;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const wf = raw as N8nWorkflow;
  return { ...wf, nodes: Array.isArray(wf.nodes) ? wf.nodes : [], connections: wf.connections && typeof wf.connections === "object" ? wf.connections : {} };
}

/** The steps in order, for the approval card: "Webhook → Tidy → Tell sales". */
function stepsLine(wf: N8nWorkflow) {
  const names = wf.nodes.filter((n) => n.type !== "n8n-nodes-base.stickyNote").map((n) => n.name);
  return names.length > 12 ? `${names.slice(0, 12).join(" → ")} → … (${names.length} steps)` : names.join(" → ");
}

const sampleText = (input: Input) => {
  const text = JSON.stringify(input.sample ?? {});
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
};

export function n8nApprovalSummary(name: string, input: Input) {
  const id = str(input, "workflow_id");
  if (name === "n8n_save") {
    const wf = workflowFrom(input);
    if (!wf) return "Save a workflow in your n8n";
    return `${id ? `Replace workflow ${id} in your n8n with` : "Create in your n8n the workflow"} "${wf.name}": ${stepsLine(wf)}.${id ? " If it's switched on, the change applies to its next runs." : " It's saved switched off: nothing runs until it's tested and you turn it on."}`;
  }
  if (name === "n8n_test" && input.safe === true) {
    return `Safe test of workflow ${id} with this test data: ${sampleText(input)}. Nothing is sent: Baba runs a temporary copy where the steps that send or change things only show what they would have sent (steps that only read data still run), then deletes the copy.`;
  }
  if (name === "n8n_test") {
    return `Test-run workflow ${id} once in your n8n with this test data: ${sampleText(input)}. Its steps really run: a step that sends an email or message, or changes a record, really does it (with this test data).`;
  }
  if (name === "n8n_publish") {
    return input.on === false ? `Switch off workflow ${id} in your n8n (it stops running by itself).` : `Switch on workflow ${id} in your n8n: from now on it runs by itself whenever its trigger fires.`;
  }
  if (name === "n8n_delete") return `Delete workflow ${id} from your n8n (its past runs go too). Baba keeps a copy, so it can be brought back.`;
  if (name === "n8n_site_form") {
    return `Send every form message from website ${str(input, "site_id")} to workflow ${id} in your n8n as well (the visitor's fields, the form's name, the page and the reference). They're still saved in Baba and emailed as before.`;
  }
  if (name === "n8n_versions") return `Put workflow ${id} in your n8n back to an earlier version (${str(input, "version_id")}). The version it has now is kept too.`;
  return name;
}

/**
 * The approval card for replacing a workflow or putting an old version back: the summary plus exactly what
 * changes (read from n8n now). Falls back to the plain summary when n8n or the history can't be read.
 */
export async function n8nApprovalText(name: string, input: Input, ctx: AppContext): Promise<string> {
  const plain = n8nApprovalSummary(name, input);
  const id = str(input, "workflow_id");
  if (name === "n8n_site_form") {
    const conn = await n8nConnection(ctx.workspace.id).catch(() => null);
    return siteFormApprovalText(conn ? apiFor(conn.config.baseUrl, conn.key) : null, conn?.config.baseUrl ?? null, input, ctx).catch(() => plain);
  }
  if (!id || (name !== "n8n_save" && name !== "n8n_versions" && !(name === "n8n_test" && input.safe === true))) return plain;
  try {
    const conn = await n8nConnection(ctx.workspace.id);
    if (!conn) return plain;
    const api = apiFor(conn.config.baseUrl, conn.key);
    if (name === "n8n_test") {
      const cat = await catalogFor(conn.config.baseUrl, api);
      const { standIns } = safeCopy(await api.getWorkflow(id), cat?.catalog ?? null);
      return `${plain}\n${standIns.length ? `Stand-ins for: ${standIns.map((s) => `${s.app} "${s.name}"`).join(", ")}.` : "Nothing in it sends or changes anything."}`;
    }
    let after: N8nWorkflow | null = null;
    let headline = plain;
    let gone = plain;
    if (name === "n8n_save") {
      const wf = workflowFrom(input);
      if (!wf) return plain;
      after = prepareWorkflow(wf);
    } else {
      const version = await findVersion(ctx, id, str(input, "version_id"));
      if (!version) return plain;
      after = version.snapshot as unknown as N8nWorkflow;
      headline = `Put workflow "${version.name}" (${id}) back to the version from ${when(version.created_at)} UTC. The version it has now is kept too, so this can be undone.`;
      gone = `Bring back workflow "${version.name}" (${id}), which was deleted, as it was at ${when(version.created_at)} UTC (the copy kept ${REASONS[version.reason] ?? "then"}). It comes back as a new workflow, switched off; nothing runs until it's tested and switched on.`;
    }
    const current = await api.getWorkflow(id).catch(() => null);
    if (!current) return gone;
    const changes = workflowChanges(current, after);
    return `${headline}\n${changes.length ? `What changes:\n${changes.map((c) => `- ${c}`).join("\n")}` : "Nothing changes: it's already like this."}`;
  } catch {
    return plain;
  }
}

/** What can't work, said before asking anyone to approve it. */
export function n8nPrecheck(name: string, input: Input): string | null {
  if (["n8n_test", "n8n_publish", "n8n_delete", "n8n_versions"].includes(name) && !str(input, "workflow_id")) return "Give workflow_id (n8n_read what: workflows lists them).";
  if (name === "n8n_versions" && input.action === "restore" && !str(input, "version_id")) return "Give version_id (action: list shows them).";
  if (name === "n8n_save" || name === "n8n_check") {
    const wf = workflowFrom(input);
    if (!wf) return "Give workflow as an object: { name, nodes, connections, settings }.";
    if (JSON.stringify(wf).length > 1_500_000) return "That workflow is too large to save in one go.";
  }
  if (name === "n8n_site_form") {
    if (!["status", "link", "unlink"].includes(str(input, "action"))) return "Give action: status, link or unlink.";
    if (input.action !== "status" && !str(input, "site_id")) return "Give site_id (action: status lists the websites).";
    if (input.action === "link" && !str(input, "workflow_id")) return "Give workflow_id: the workflow whose Webhook step should get the form messages.";
  }
  if (name === "n8n_test" && input.safe !== undefined && typeof input.safe !== "boolean") return "Give safe as true or false.";
  if (name === "n8n_test" && input.sample !== undefined && (typeof input.sample !== "object" || input.sample === null)) return "Give sample as an object (one item) or a list of objects (several items).";
  return null;
}

const NOT_CONNECTED = "n8n isn't connected to this workspace yet. Call n8n_connect: it shows a secure box in the chat for the n8n address and an n8n API key. Then try again.";

export async function runN8nTool(name: string, input: Input, scope: { ctx: AppContext }): Promise<Result> {
  const { ctx } = scope;
  if (n8nNeedsApproval(name, input) && ctx.workspace.role === "viewer") return fail("Viewers can't make changes in n8n. Ask an owner, admin or member.");
  const problem = n8nPrecheck(name, input);
  if (problem) return fail(problem);
  const conn = await n8nConnection(ctx.workspace.id);
  if (!conn) return fail(NOT_CONNECTED);
  const api = apiFor(conn.config.baseUrl, conn.key);
  const base = conn.config.baseUrl;
  try {
    const result = await runInner(name, input, api, base, ctx);
    if (!result.isError && n8nChanges(name, input)) {
      await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: `integration.${name}`, targetType: "n8n_workflow", targetId: str(input, "workflow_id") || null, details: name === "n8n_publish" ? { on: input.on !== false } : name === "n8n_site_form" ? { action: str(input, "action"), site_id: str(input, "site_id") } : {} });
    }
    return result;
  } catch (error) {
    if (error instanceof N8nError && error.status === 401) return fail(`${error.message} (Call n8n_connect with reconnect: true to show the secure box again.)`);
    return fail(error instanceof Error ? error.message : "Something went wrong talking to n8n.");
  }
}

async function runInner(name: string, input: Input, api: N8nApi, base: string, ctx: AppContext): Promise<Result> {
  const link = (id: string) => `${base}/workflow/${id}`;
  switch (name) {
    case "n8n_status": {
      const [workflows, creds, cat] = await Promise.all([api.listWorkflows({ limit: 100 }), api.listCredentials({ limit: 100 }).catch(() => null), catalogFor(base, api)]);
      return {
        isError: false,
        text: [
          `n8n at ${base}: connected.`,
          `Workflows (${workflows.data.length}${workflows.nextCursor ? "+" : ""}): ${workflows.data.slice(0, 40).map((w) => `${w.name} [id ${w.id}${w.active || w.activeVersionId ? ", on" : ", off"}]`).join("; ") || "none yet"}`,
          creds
            ? `Credentials (app logins) you can use (${creds.data.length}): ${creds.data.map((c) => `${c.name} [id ${c.id}, type ${c.type}]`).join("; ") || "none yet"}`
            : "Credentials: this API key can't list them (only an owner's or admin's key can). Ask the user which ones exist, or make new ones with n8n_credential_request.",
          cat ? `Node list: ${cat.catalog.size} nodes installed (search with n8n_nodes).` : "Node list: couldn't be read from this n8n; n8n_nodes won't work, so write nodes you're sure of and rely on the test run.",
        ].join("\n"),
      };
    }
    case "n8n_nodes": {
      const cat = await catalogFor(base, api);
      if (!cat) return fail("This n8n's node list (/types/nodes.json) couldn't be read. Write nodes you're sure of; n8n_check and the test run will show mistakes.");
      if (str(input, "action") === "details") {
        const type = str(input, "type");
        const version = typeof input.version === "number" ? input.version : undefined;
        const details = nodeDetails(cat.raw, type, version);
        return details ? { text: details, isError: false } : fail(`No node ${type} on this n8n. Search with action: search first.`);
      }
      const found = findNodes(cat.catalog, str(input, "query"), 20);
      if (!found.length) return { text: `No node matches "${str(input, "query")}". Try other words, or use the HTTP Request node (n8n-nodes-base.httpRequest) for an app without its own node.`, isError: false };
      return {
        isError: false,
        text: found
          .map((n) => `- ${n.displayName}: ${n.type}, versions ${n.versions.join(", ")}${n.trigger ? ", TRIGGER" : ""}${n.credentials.length ? `, credentials ${n.credentials.map((c) => c.name).join(" / ")}` : ""} · ${n.description}`)
          .join("\n"),
      };
    }
    case "n8n_read":
      return readTool(api, input, link, base);
    case "n8n_check": {
      const wf = prepareWorkflow(workflowFrom(input)!);
      const cat = await catalogFor(base, api);
      const { problems, warnings } = checkWorkflow(wf, cat?.catalog ?? null);
      return {
        isError: false,
        text: problems.length
          ? `Not ready: fix these, then check again.\n${problems.map((p) => `- ${p}`).join("\n")}${warnings.length ? `\nAlso:\n${warnings.map((w) => `- ${w}`).join("\n")}` : ""}`
          : `Ready to save (${wf.nodes.length} steps: ${stepsLine(wf)}).${warnings.length ? `\nWorth a look:\n${warnings.map((w) => `- ${w}`).join("\n")}` : ""}`,
      };
    }
    case "n8n_save": {
      const wf = prepareWorkflow(workflowFrom(input)!);
      const cat = await catalogFor(base, api);
      const { problems, warnings } = checkWorkflow(wf, cat?.catalog ?? null);
      if (problems.length) return fail(`Not saved: fix these first.\n${problems.map((p) => `- ${p}`).join("\n")}`);
      const id = str(input, "workflow_id");
      let history = "";
      if (id) {
        const current = await api.getWorkflow(id);
        const changes = workflowChanges(current, wf);
        const kept = await keepVersion(ctx, id, current, "before_change");
        history = `\nChanged:${changes.length ? `\n${changes.map((c) => `- ${c}`).join("\n")}` : " nothing (it was already like this)."}\n${kept ? "The version before this change is kept: n8n_versions puts it back." : "No copy of the previous version was kept (version history needs the database update 20270119090000_automation_extras.sql)."}`;
      }
      const saved = id ? await api.updateWorkflow(id, wf) : await api.createWorkflow(wf);
      return {
        isError: false,
        text: `${id ? "Updated" : "Created"} "${saved.name}" (workflow_id ${saved.id}), switched ${saved.active ? "on" : "off"}. Open it: ${link(saved.id)}${history}${warnings.length ? `\nWorth a look:\n${warnings.map((w) => `- ${w}`).join("\n")}` : ""}\nNext: test it with n8n_test and realistic sample data.`,
      };
    }
    case "n8n_test": {
      const id = str(input, "workflow_id");
      const cat = await catalogFor(base, api);
      const result = await testWorkflow({ api, catalog: cat?.catalog ?? null }, id, input.sample ?? {}, str(input, "trigger") || undefined, { safe: input.safe === true });
      return {
        isError: false,
        text: result.safe
          ? `${result.text}${result.ok ? "\nIf what would have been sent looks right, a real test (safe: false) also checks the app logins, and really sends: ask the user first." : "\nFix what failed (n8n_save with this workflow_id), then test again."}`
          : `${result.text}\nSee the run in n8n: ${base}/workflow/${id}/executions${result.ok ? "" : "\nFix what failed (n8n_save with this workflow_id), then test again."}`,
      };
    }
    case "n8n_publish": {
      const id = str(input, "workflow_id");
      if (input.on === false) {
        await api.unpublish(id);
        return { text: `Workflow ${id} is switched off.`, isError: false };
      }
      await api.publish(id);
      return { text: `Workflow ${id} is switched on: it now runs by itself whenever its trigger fires. Its runs: ${base}/workflow/${id}/executions`, isError: false };
    }
    case "n8n_delete": {
      const id = str(input, "workflow_id");
      const current = await api.getWorkflow(id);
      const kept = await keepVersion(ctx, id, current, "before_delete");
      await api.deleteWorkflow(id);
      return { text: `Workflow "${current.name}" (${id}) is deleted.${kept ? " A copy is kept: n8n_versions can bring it back (as a new workflow, switched off)." : ""}`, isError: false };
    }
    case "n8n_site_form":
      return siteFormTool(api, base, input, ctx);
    case "n8n_versions":
      return versionsTool(api, input, link, ctx);
    default:
      return fail(`Unknown tool "${name}".`);
  }
}

// ---- Version history (a copy before every change, restore or delete) ----

const VERSIONS = "n8n_workflow_versions";
const KEEP_VERSIONS = 30;
const REASONS: Record<string, string> = { before_change: "before a change", before_delete: "before it was deleted", before_restore: "before a restore" };

/** Keeps a copy of the workflow as n8n has it now. false when it couldn't (history isn't set up). */
async function keepVersion(ctx: AppContext, workflowId: string, wf: N8nWorkflow, reason: "before_change" | "before_delete" | "before_restore") {
  const db = getSupabaseAdmin();
  const snapshot = { name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: wf.settings ?? {} };
  const { error } = await db.from(VERSIONS).insert({ workspace_id: ctx.workspace.id, workflow_id: workflowId, name: String(wf.name ?? "").slice(0, 200), reason, snapshot: snapshot as unknown as Json, created_by: ctx.user.id });
  if (error) {
    if (isMissingTable(error)) warnMissingUpdateOnce("n8n version history", VERSIONS);
    else console.error("[n8n] keep version", error.message);
    return false;
  }
  const { data: old } = await db.from(VERSIONS).select("id").eq("workspace_id", ctx.workspace.id).eq("workflow_id", workflowId).order("created_at", { ascending: false }).range(KEEP_VERSIONS, KEEP_VERSIONS + 50);
  if (old?.length) await db.from(VERSIONS).delete().in("id", old.map((v) => v.id));
  return true;
}

async function findVersion(ctx: AppContext, workflowId: string, versionId: string) {
  const { data, error } = await getSupabaseAdmin().from(VERSIONS).select("id, workflow_id, name, reason, snapshot, created_at").eq("workspace_id", ctx.workspace.id).eq("workflow_id", workflowId).eq("id", versionId).maybeSingle();
  if (error && isMissingTable(error)) throw new Error("Version history isn't set up on this server yet (database update 20270119090000_automation_extras.sql).");
  return data;
}

const when = (iso: string) => iso.slice(0, 16).replace("T", " ");

async function versionsTool(api: N8nApi, input: Input, link: (id: string) => string, ctx: AppContext): Promise<Result> {
  const id = str(input, "workflow_id");
  if (str(input, "action") === "restore") {
    const version = await findVersion(ctx, id, str(input, "version_id"));
    if (!version) return fail("No such version of this workflow. List them with action: list.");
    const snapshot = version.snapshot as unknown as N8nWorkflow;
    const current = await api.getWorkflow(id).catch((e: unknown) => (e instanceof N8nError && e.status === 404 ? null : Promise.reject(e)));
    if (!current) {
      const made = await api.createWorkflow(prepareWorkflow({ ...snapshot }));
      return { isError: false, text: `Workflow ${id} no longer exists in n8n, so the version from ${when(version.created_at)} was brought back as a new workflow: "${made.name}" (workflow_id ${made.id}), switched off. Open it: ${link(made.id)}\nTest it before switching it on.` };
    }
    const changes = workflowChanges(current, snapshot);
    const kept = await keepVersion(ctx, id, current, "before_restore");
    await api.updateWorkflow(id, { ...snapshot });
    return {
      isError: false,
      text: `Workflow "${snapshot.name}" (${id}) is back to the version from ${when(version.created_at)} (${current.active ? "still switched on" : "switched off"}).${changes.length ? `\nWhat changed back:\n${changes.map((c) => `- ${c}`).join("\n")}` : " It was already the same."}${kept ? "\nThe version you had just now is kept too, so this can be undone." : ""}\nTest it with n8n_test to make sure it works.`,
    };
  }
  const { data, error } = await getSupabaseAdmin().from(VERSIONS).select("id, name, reason, created_at, created_by").eq("workspace_id", ctx.workspace.id).eq("workflow_id", id).order("created_at", { ascending: false }).limit(KEEP_VERSIONS);
  if (error) return fail(isMissingTable(error) ? "Version history isn't set up on this server yet (database update 20270119090000_automation_extras.sql)." : `Couldn't read the versions: ${error.message}`);
  if (!data.length) return { isError: false, text: `No earlier versions of workflow ${id} are kept yet. Baba keeps one each time it changes, restores or deletes a workflow.` };
  return { isError: false, text: `Earlier versions of workflow ${id}, newest first (version_id, when, name):\n${data.map((v) => `- ${v.id}: ${when(v.created_at)} UTC, "${v.name}", kept ${REASONS[v.reason] ?? v.reason}`).join("\n")}` };
}

async function readTool(api: N8nApi, input: Input, link: (id: string) => string, base: string): Promise<Result> {
  const what = str(input, "what");
  const limit = Math.min(Math.max(Number(input.limit) || 25, 1), 100);
  const cursor = str(input, "cursor") || undefined;
  switch (what) {
    case "workflows": {
      const page = await api.listWorkflows({ limit, cursor, name: str(input, "name") || undefined });
      const lines = page.data.map((w) => `- ${w.name} [id ${w.id}, ${w.active || w.activeVersionId ? "on" : "off"}${w.updatedAt ? `, changed ${w.updatedAt.slice(0, 10)}` : ""}]`);
      return { text: `${lines.join("\n") || "No workflows."}${page.nextCursor ? `\nMore: cursor "${page.nextCursor}"` : ""}`, isError: false };
    }
    case "workflow": {
      const id = str(input, "workflow_id");
      if (!id) return fail("Give workflow_id.");
      const wf = await api.getWorkflow(id);
      return { text: cut(`Workflow "${wf.name}" (${link(id)}):\n${JSON.stringify({ name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: wf.settings, active: wf.active })}`), isError: false };
    }
    case "executions": {
      const page = await api.listExecutions({ workflowId: str(input, "workflow_id") || undefined, status: str(input, "status") || undefined, limit, cursor });
      const lines = page.data.map((e) => `- run ${e.id}: ${e.status ?? "?"}${e.workflowId ? `, workflow ${e.workflowId}` : ""}${e.startedAt ? `, ${String(e.startedAt).slice(0, 16).replace("T", " ")}` : ""}`);
      return { text: `${lines.join("\n") || "No runs."}${page.nextCursor ? `\nMore: cursor "${page.nextCursor}"` : ""}`, isError: false };
    }
    case "execution": {
      const id = str(input, "execution_id");
      if (!id) return fail("Give execution_id.");
      const execution = await api.getExecution(id);
      const wf = typeof execution.workflowId === "string" ? await api.getWorkflow(execution.workflowId).catch(() => null) : null;
      return { text: summarizeExecution(execution, wf).text, isError: false };
    }
    case "explain": {
      const id = str(input, "workflow_id");
      if (!id) return fail("Give workflow_id.");
      const [wf, runs, cat] = await Promise.all([api.getWorkflow(id), api.listExecutions({ workflowId: id, limit: 5 }).catch(() => null), catalogFor(base, api)]);
      const recent = (runs?.data ?? []).map((e) => `${e.status ?? "?"}${e.startedAt ? ` ${when(String(e.startedAt))}` : ""}${e.mode === "manual" ? " (test)" : ""}`);
      return {
        isError: false,
        text: `${explainWorkflow(wf, cat?.catalog ?? null)}\nSwitched ${wf.active ? "on" : "off"}. Last runs: ${recent.join("; ") || "none yet"}.\nOpen it: ${link(id)}\n(Explain this to the user in plain words, step by step; show the tree as a code block.)`,
      };
    }
    case "failures": {
      const list = await findFailures(api, 7 * 86_400_000);
      if (!list.length) return { text: "No switched-on workflow has a failed latest run in the last 7 days.", isError: false };
      return {
        isError: false,
        text: list
          .map((f) => `- ${f.name} [workflow_id ${f.workflowId}]: failed ${f.failedRunIds.length}x, last ${f.lastFailedAt.slice(0, 16).replace("T", " ")} (run ${f.failedRunIds[0]})${f.reason ? `: ${f.reason}` : ""}`)
          .join("\n"),
      };
    }
    case "credentials": {
      const page = await api.listCredentials({ limit: 100, cursor });
      return { text: page.data.map((c) => `- ${c.name} [id ${c.id}, type ${c.type}]`).join("\n") || "No credentials yet.", isError: false };
    }
    case "credential_fields": {
      const type = str(input, "credential_type");
      if (!CRED_TYPE.test(type)) return fail("Give credential_type, e.g. slackApi (n8n_nodes details lists the types a node takes).");
      const form = credentialFields(await api.credentialSchema(type));
      return {
        isError: false,
        text: form.oauth
          ? `${type} is a sign-in (OAuth) credential: the user signs in inside n8n (Credentials → Add credential → ${type}). n8n_credential_request shows them how.`
          : `${type} fields: ${form.fields.map((f) => `${f.name}${f.required ? " (required)" : ""}`).join(", ")}. The user types them into the n8n_credential_request form; never ask for them in the chat.`,
      };
    }
    default:
      return fail('Pick what: "workflows", "workflow", "explain", "executions", "execution", "failures", "credentials" or "credential_fields".');
  }
}
