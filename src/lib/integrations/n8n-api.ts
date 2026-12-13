import { writableWorkflow, type N8nWorkflow } from "./n8n-workflow";

/**
 * A small client for n8n's public REST API (v1), from n8n's own OpenAPI description
 * (packages/cli/src/public-api/v1): workflows (create, replace, publish), executions, credentials and
 * the run API (newer n8n). The key goes in the X-N8N-API-KEY header. The node catalog is read from
 * the instance's editor files (/types/nodes.json), which the API doesn't offer.
 *
 * No "server-only" import: the unit tests drive it with a fake fetch.
 */

export class N8nError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;
type Page<T> = { data: T[]; nextCursor: string | null };
export type WorkflowSummary = { id: string; name: string; active?: boolean; activeVersionId?: string | null; updatedAt?: string; isArchived?: boolean; tags?: { name: string }[] };
export type Execution = Record<string, unknown> & { id: string; status?: string; workflowId?: string; startedAt?: string | null; stoppedAt?: string | null };
export type CredentialSummary = { id: string; name: string; type: string; createdAt?: string; updatedAt?: string };
export type CredentialSchema = { type: string; properties: Record<string, Record<string, unknown>>; required: string[]; additionalProperties?: boolean; allOf?: unknown[] };
export type RunRequest = { runData: Record<string, unknown>; destinationNode: { nodeName: string; mode: "inclusive" | "exclusive" }; dirtyNodeNames?: string[] };

function friendly(status: number, said: string) {
  if (status === 401) return "n8n didn't accept the API key. Make a new one in n8n → Settings → n8n API and connect again.";
  if (status === 403) return `n8n refused this: the API key or its user is missing a permission for it (${said || "forbidden"}). In n8n → Settings → n8n API, give the key the scopes Baba needs (or no scope limits), or use an owner's or admin's key.`;
  if (status === 404) return `n8n couldn't find that (${said || "not found"}).`;
  if (status === 429) return "n8n's rate limit was reached. Wait a minute and try again.";
  if (status >= 500) return `n8n had a problem (${status}${said ? `: ${said}` : ""}). Try again in a minute.`;
  return `n8n said: ${said || `error ${status}`}.`;
}

export function createN8nApi(baseUrl: string, key: string, opts: { fetch?: Fetch; timeoutMs?: number } = {}) {
  const doFetch = opts.fetch ?? fetch;
  const base = baseUrl.replace(/\/+$/, "");

  async function call<T>(method: string, path: string, opts2: { query?: Record<string, string | number | boolean | undefined>; body?: unknown } = {}): Promise<T> {
    const url = new URL(`${base}/api/v1${path}`);
    for (const [k, v] of Object.entries(opts2.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        headers: { "X-N8N-API-KEY": key, accept: "application/json", ...(opts2.body !== undefined ? { "content-type": "application/json" } : {}) },
        body: opts2.body !== undefined ? JSON.stringify(opts2.body) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new N8nError(`Couldn't reach n8n at ${base} (${why}). Check the address and that the n8n is online.`, 0);
    }
    const text = await response.text();
    if (response.status >= 300 && response.status < 400) throw new N8nError(`n8n sent Baba to another address (${response.status}). Check the n8n address: use the one in your browser's address bar when n8n is open.`, response.status);
    if (!response.ok) {
      let said = "";
      try {
        const data = JSON.parse(text) as { message?: unknown };
        said = typeof data.message === "string" ? data.message : "";
      } catch {
        said = text;
      }
      said = said.split(key).join("[key]").replace(/\s+/g, " ").trim().slice(0, 400);
      throw new N8nError(friendly(response.status, said), response.status);
    }
    if (!text) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new N8nError("n8n answered with something that isn't JSON. Check the address points at n8n itself.", response.status);
    }
  }

  /** The newer path, then the older one when this n8n doesn't have it yet. */
  async function either<T>(method: string, newer: string, older: string): Promise<T> {
    try {
      return await call<T>(method, newer);
    } catch (error) {
      if (error instanceof N8nError && (error.status === 404 || error.status === 405)) return call<T>(method, older);
      throw error;
    }
  }

  return {
    listWorkflows: (q: { limit?: number; cursor?: string; name?: string; active?: boolean } = {}) => call<Page<WorkflowSummary>>("GET", "/workflows", { query: q }),
    getWorkflow: (id: string) => call<N8nWorkflow & { id: string }>("GET", `/workflows/${encodeURIComponent(id)}`),
    createWorkflow: (wf: N8nWorkflow) => call<N8nWorkflow & { id: string }>("POST", "/workflows", { body: writableWorkflow(wf) }),
    updateWorkflow: (id: string, wf: N8nWorkflow) => call<N8nWorkflow & { id: string }>("PUT", `/workflows/${encodeURIComponent(id)}`, { body: writableWorkflow(wf) }),
    deleteWorkflow: (id: string) => call<unknown>("DELETE", `/workflows/${encodeURIComponent(id)}`),
    publish: (id: string) => either<WorkflowSummary>("POST", `/workflows/${encodeURIComponent(id)}/publish`, `/workflows/${encodeURIComponent(id)}/activate`),
    unpublish: (id: string) => either<WorkflowSummary>("POST", `/workflows/${encodeURIComponent(id)}/unpublish`, `/workflows/${encodeURIComponent(id)}/deactivate`),
    runWorkflow: (id: string, body: RunRequest) => call<{ executionId: string }>("POST", `/workflows/${encodeURIComponent(id)}/run`, { body }),
    listExecutions: (q: { workflowId?: string; status?: string; limit?: number; cursor?: string; includeData?: boolean } = {}) => call<Page<Execution>>("GET", "/executions", { query: q }),
    getExecution: (id: string) => call<Execution>("GET", `/executions/${encodeURIComponent(id)}`, { query: { includeData: true } }),
    listCredentials: (q: { limit?: number; cursor?: string } = {}) => call<Page<CredentialSummary>>("GET", "/credentials", { query: q }),
    credentialSchema: (type: string) => call<CredentialSchema>("GET", `/credentials/schema/${encodeURIComponent(type)}`),
    createCredential: (c: { name: string; type: string; data: Record<string, unknown> }) => call<CredentialSummary>("POST", "/credentials", { body: c }),
    testCredential: (id: string) => call<{ status: "OK" | "Error"; message: string }>("POST", `/credentials/${encodeURIComponent(id)}/test`),
    deleteCredential: (id: string) => call<unknown>("DELETE", `/credentials/${encodeURIComponent(id)}`),
    /** Every node installed on this n8n (the editor's own list; no key needed). */
    async nodeTypes(): Promise<unknown> {
      const response = await doFetch(`${base}/types/nodes.json`, { redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) });
      if (!response.ok) throw new N8nError(`n8n's node list isn't available (${response.status}).`, response.status);
      return response.json();
    },
    /** Calls a webhook on this n8n (for test copies on older n8n versions). */
    async callWebhook(path: string, body: unknown) {
      const response = await doFetch(`${base}/webhook/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) });
      return response.status;
    },
  };
}

export type N8nApi = ReturnType<typeof createN8nApi>;
