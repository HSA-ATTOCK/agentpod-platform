import { createHash } from "node:crypto";
import type { DeployProgress } from "@/types/chat";
import { unzipSync } from "fflate";
import { hideSecrets } from "@/lib/monitoring/hide-secrets";

/**
 * Vercel REST API client used by Baba's Vercel connection (a personal access token from
 * vercel.com/account/tokens). Endpoints, headers and fields follow Vercel's official SDK
 * (@vercel/sdk) and the upload flow of Vercel's own CLI (@vercel/client):
 * - POST /v2/files           upload one file; headers x-now-digest (SHA-1 hex) and x-now-size
 * - POST /v13/deployments    create a deployment from uploaded files ({ file, sha, size })
 * - GET  /v13/deployments/:id   readyState QUEUED | INITIALIZING | BUILDING | READY | ERROR | CANCELED | BLOCKED
 * - GET  /v3/deployments/:id/events  build logs
 * - GET  /v10/projects/:p/env, /v1/projects/:p/env/:id  a project's settings (only to hide their values in build logs)
 * - GET  /v2/user, /v2/teams, /v9|v10|v11 projects, /v10 env, /v10 domains, /v6 domain config
 * - GET  /v7/deployments?projectId=   a project's deployments, newest first
 * - GET  /v9/projects/:id/domains      a project's domains (verified, redirect)
 * - POST /v10/projects/:id/promote/:deploymentId   make a production deployment live without a rebuild
 * - POST /v1/projects/:id/rollback/:deploymentId   Instant Rollback to an earlier production deployment
 * - POST /v11/projects { gitRepository: { type: "github", repo } }, POST /v9/projects/:id/link   a project
 *   connected to a GitHub repository (every push then deploys by itself; needs Vercel's GitHub app on it)
 * - POST /v13/deployments { gitSource: { type: "github", org, repo, ref } }   deploy a branch of that repository
 *   (after one, Vercel stops making new production deployments live by itself until one is promoted)
 * Every call adds ?teamId= when the connection is set to a team.
 * No "server-only" import: the unit tests drive this file with a fake Vercel.
 */

export const VERCEL_API = "https://api.vercel.com";

export class VercelError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export type VercelUser = { id: string; username: string; email: string; name: string | null; defaultTeamId: string | null };
export type VercelTeam = { id: string; slug: string; name: string };
export type VercelDeployment = {
  id: string;
  url: string;
  name?: string;
  readyState: string;
  alias?: string[];
  aliasAssigned?: boolean | number | null;
  aliasError?: { code?: string; message?: string } | null;
  errorMessage?: string | null;
  errorCode?: string;
  inspectorUrl?: string | null;
  target?: string | null;
  projectId?: string;
  createdAt?: number;
  /** When READY: STAGED (built, not serving production), ROLLING or PROMOTED. */
  readySubstate?: string;
};
/** One row of a project's deployment history. */
export type DeploymentSummary = {
  id: string;
  url: string;
  createdAt: number;
  readyState: string;
  readySubstate: string | null;
  target: string | null;
  creator: string | null;
  inspectorUrl: string | null;
  errorMessage: string | null;
  isRollbackCandidate: boolean;
  /** Set by Baba's deploys: the Baba website it came from. */
  babaSiteId: string | null;
};
export type ProjectDomain = { name: string; apexName: string; verified: boolean; redirect: string | null; gitBranch: string | null; verification: { type: string; domain: string; value: string; reason: string }[] };
/** The project, with its last promote or rollback (Vercel only sends that with rollbackInfo=true). */
export type ProjectInfo = {
  id: string;
  name: string;
  framework?: string | null;
  targets?: Record<string, { id?: string; url?: string; alias?: string[]; readyState?: string; createdAt?: number } | null>;
  lastAliasRequest?: { type?: string; fromDeploymentId?: string | null; toDeploymentId?: string; jobStatus?: string; requestedAt?: number } | null;
  /** The Git repository the project is connected to, if any. */
  link?: { type?: string; org?: string; repo?: string; repoId?: number; productionBranch?: string } | null;
};
export type DeployFile = { path: string; bytes: Uint8Array };
/** A project routing rule. src and dest as written (e.g. "/shop/:path*"); hosts: the domains it's limited to. */
export type ProjectRoute = { id: string; name: string; enabled: boolean; src: string | null; dest: string | null; hosts: string[] };
export type FrameworkChoice = "static" | "nextjs" | "auto";

type Options = { fetch?: typeof fetch; baseUrl?: string; sleep?: (ms: number) => Promise<void> };

const sha1 = (bytes: Uint8Array) => createHash("sha1").update(bytes).digest("hex");

/** Plain-English messages for Vercel's errors. */
function friendly(status: number, code: string, message: string, invalidToken = false) {
  // Vercel answers a wrong or revoked token with 403 and invalidToken: true
  if (status === 401 || invalidToken || code === "invalidToken" || code === "not_authorized" || code === "missing_token") {
    return "Vercel didn't accept the token (wrong, expired or deleted). Create a new one at vercel.com/account/tokens and connect again.";
  }
  if (status === 403) {
    return `Vercel refused this (${message || code}). The token may not have access to the chosen team, or the team's plan doesn't allow it.`;
  }
  if (status === 429) return "Vercel's rate limit was reached. Wait a few minutes and try again.";
  if (status === 402) return `Vercel says the account's plan doesn't allow this: ${message || code}.`;
  return message || `Vercel answered with error ${status}${code ? ` (${code})` : ""}.`;
}

export function createVercelApi(token: string, teamId: string | null, options: Options = {}) {
  const doFetch = options.fetch ?? fetch;
  const base = (options.baseUrl ?? VERCEL_API).replace(/\/+$/, "");
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  async function call<T>(
    method: string,
    path: string,
    { query = {}, body, headers = {}, team = true }: { query?: Record<string, string | number | undefined>; body?: BodyInit | object; headers?: Record<string, string>; team?: boolean } = {},
  ): Promise<T> {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    if (team && teamId) url.searchParams.set("teamId", teamId);
    const isJson = body !== undefined && !(body instanceof Uint8Array) && typeof body !== "string";
    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(isJson ? { "Content-Type": "application/json" } : {}), ...headers },
        body: body === undefined ? undefined : isJson ? JSON.stringify(body) : (body as BodyInit),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new VercelError(`Couldn't reach Vercel: ${error instanceof Error ? error.message : "no answer"}.`, 0, "network");
    }
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) {
      const err = (data as { error?: { code?: string; message?: string; invalidToken?: boolean } } | null)?.error ?? {};
      throw new VercelError(friendly(response.status, err.code ?? "", err.message ?? "", err.invalidToken === true), response.status, err.code ?? "", err as Record<string, unknown>);
    }
    return data as T;
  }

  // Each project's setting values, read once per connection and used only to blank them out of
  // build logs (a build can print them, and the log is shown in chat and read by Claude)
  const settingValues = new Map<string, Promise<string[]>>();
  type RawEnv = { id?: string; type?: string; value?: unknown; decrypted?: boolean };
  async function readSettingValues(project: string) {
    const p = encodeURIComponent(project);
    const data = await call<{ envs?: RawEnv[] } | RawEnv[] | RawEnv>("GET", `/v10/projects/${p}/env`, { query: { decrypt: "true" } });
    const envs: RawEnv[] = Array.isArray(data) ? data : Array.isArray((data as { envs?: RawEnv[] })?.envs) ? (data as { envs: RawEnv[] }).envs : data ? [data as RawEnv] : [];
    const values: string[] = [];
    const unread: string[] = [];
    for (const e of envs) {
      // Vercel never gives "sensitive" ones back, and its own system ones aren't secret
      if (e.type === "sensitive" || e.type === "system") continue;
      if (typeof e.value === "string" && (e.decrypted === true || e.type === "plain")) values.push(e.value);
      else if (e.id) unread.push(e.id);
    }
    // The list may not include the values (Vercel is retiring decrypt=true): ask for each one
    const ids = unread.slice(0, 100);
    for (let i = 0; i < ids.length; i += 10) {
      const batch = await Promise.all(ids.slice(i, i + 10).map((id) => call<RawEnv>("GET", `/v1/projects/${p}/env/${encodeURIComponent(id)}`).catch(() => null)));
      for (const e of batch) if (e && typeof e.value === "string" && e.decrypted !== false) values.push(e.value);
    }
    return values;
  }
  function projectSettingValues(project: string) {
    let found = settingValues.get(project);
    if (!found) {
      found = readSettingValues(project).catch(() => []);
      settingValues.set(project, found);
    }
    return found;
  }

  const api = {
    async user(): Promise<VercelUser> {
      const data = await call<{ user: Partial<VercelUser> & { id: string } }>("GET", "/v2/user", { team: false });
      const u = data.user;
      return { id: u.id, username: u.username ?? "", email: u.email ?? "", name: u.name ?? null, defaultTeamId: u.defaultTeamId ?? null };
    },

    async teams(): Promise<VercelTeam[]> {
      const data = await call<{ teams?: { id: string; slug?: string; name?: string | null }[] }>("GET", "/v2/teams", { query: { limit: 100 }, team: false });
      return (data.teams ?? []).map((t) => ({ id: t.id, slug: t.slug ?? t.id, name: t.name || t.slug || t.id }));
    },

    async projects(limit = 30) {
      const data = await call<{ projects?: { id: string; name: string; framework?: string | null; updatedAt?: number; targets?: Record<string, { alias?: string[] } | null> }[] }>(
        "GET",
        "/v10/projects",
        { query: { limit } },
      );
      return (data.projects ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        framework: p.framework ?? null,
        updatedAt: p.updatedAt ?? null,
        productionDomains: p.targets?.production?.alias ?? [],
      }));
    },

    /** The project, or null if there's none with that name. `rollbackInfo`: also its last promote or rollback. */
    async project(name: string, { rollbackInfo = false }: { rollbackInfo?: boolean } = {}) {
      try {
        return await call<ProjectInfo>("GET", `/v9/projects/${encodeURIComponent(name)}`, rollbackInfo ? { query: { rollbackInfo: "true" } } : {});
      } catch (error) {
        if (error instanceof VercelError && error.status === 404) return null;
        throw error;
      }
    },

    /** A project's deployments, newest first. */
    async deployments(projectId: string, { limit = 20, target }: { limit?: number; target?: "production" | "preview" } = {}): Promise<DeploymentSummary[]> {
      type Raw = {
        uid?: string;
        id?: string;
        url?: string;
        created?: number;
        createdAt?: number;
        readyState?: string;
        state?: string;
        readySubstate?: string;
        target?: string | null;
        creator?: { username?: string; email?: string } | null;
        inspectorUrl?: string | null;
        errorMessage?: string | null;
        isRollbackCandidate?: boolean | null;
        meta?: Record<string, string> | null;
      };
      const data = await call<{ deployments?: Raw[] }>("GET", "/v7/deployments", { query: { projectId, limit, target } });
      return (data.deployments ?? []).map((d) => ({
        id: d.uid ?? d.id ?? "",
        url: d.url ? `https://${d.url}` : "",
        createdAt: d.createdAt ?? d.created ?? 0,
        readyState: d.readyState ?? d.state ?? "QUEUED",
        readySubstate: d.readySubstate ?? null,
        target: d.target ?? null,
        creator: d.creator?.username ?? d.creator?.email ?? null,
        inspectorUrl: d.inspectorUrl ?? null,
        errorMessage: d.errorMessage ?? null,
        isRollbackCandidate: d.isRollbackCandidate === true,
        babaSiteId: d.meta?.babaSiteId ?? null,
      }));
    },

    /** The domains on a project. */
    async projectDomains(project: string): Promise<ProjectDomain[]> {
      const data = await call<{ domains?: (Partial<ProjectDomain> & { name: string })[] }>("GET", `/v9/projects/${encodeURIComponent(project)}/domains`, { query: { limit: 50 } });
      return (data.domains ?? []).map((d) => ({
        name: d.name,
        apexName: d.apexName ?? d.name,
        verified: d.verified !== false,
        redirect: d.redirect ?? null,
        gitBranch: d.gitBranch ?? null,
        verification: d.verification ?? [],
      }));
    },

    /** Makes a production deployment serve the project's production domains, without a rebuild. */
    promote(projectId: string, deploymentId: string) {
      return call<unknown>("POST", `/v10/projects/${encodeURIComponent(projectId)}/promote/${encodeURIComponent(deploymentId)}`);
    },

    /** Instant Rollback: an earlier production deployment serves the production domains again. */
    rollback(projectId: string, deploymentId: string, description?: string) {
      return call<unknown>("POST", `/v1/projects/${encodeURIComponent(projectId)}/rollback/${encodeURIComponent(deploymentId)}`, { query: { description } });
    },

    /** Builds an existing deployment again, for production (same files, current settings). */
    rebuild(project: string, deploymentId: string, meta?: Record<string, string>) {
      return call<VercelDeployment>("POST", "/v13/deployments", {
        body: { name: project, project, deploymentId, target: "production", ...(meta ? { meta } : {}) },
        query: { forceNew: 1 },
      });
    },

    /** framework: a Vercel preset ("nextjs"), null for plain files, undefined to let Vercel detect it on the first build. */
    createProject(name: string, framework?: string | null) {
      return call<{ id: string; name: string }>("POST", "/v11/projects", { body: framework === undefined ? { name } : { name, framework } });
    },

    /** A new project connected to a GitHub repository ("owner/name"): pushes to it deploy by themselves. */
    createGitProject(name: string, repo: string, framework?: string | null) {
      return call<ProjectInfo>("POST", "/v11/projects", { body: { name, gitRepository: { type: "github", repo }, ...(framework === undefined ? {} : { framework }) } });
    },

    /** Connects an existing project to a GitHub repository ("owner/name"). */
    linkGitHub(project: string, repo: string) {
      return call<ProjectInfo>("POST", `/v9/projects/${encodeURIComponent(project)}/link`, { body: { type: "github", repo } });
    },

    /** Deploys a branch (or commit) of the project's GitHub repository. */
    deployFromGitHub(input: { project: string; org: string; repo: string; ref: string; production: boolean; meta?: Record<string, string> }) {
      return call<VercelDeployment>("POST", "/v13/deployments", {
        body: { name: input.project, project: input.project, gitSource: { type: "github", org: input.org, repo: input.repo, ref: input.ref }, ...(input.production ? { target: "production" } : {}), ...(input.meta ? { meta: input.meta } : {}) },
        query: { skipAutoDetectionConfirmation: 1 },
      });
    },

    /** Creates the project if it doesn't exist yet. */
    async ensureProject(name: string, framework?: string | null) {
      return (await api.project(name)) ?? (await api.createProject(name, framework));
    },

    /** Uploads files Vercel doesn't have yet (it keeps them by SHA-1, so unchanged files are quick). */
    async upload(files: { sha: string; bytes: Uint8Array }[], onlyShas?: Set<string>) {
      const unique = [...new Map(files.map((f) => [f.sha, f])).values()].filter((f) => !onlyShas || onlyShas.has(f.sha));
      let next = 0;
      const worker = async () => {
        while (next < unique.length) {
          const file = unique[next++];
          for (let attempt = 1; ; attempt++) {
            try {
              await call("POST", "/v2/files", {
                body: file.bytes,
                headers: {
                  "Content-Type": "application/octet-stream",
                  "x-now-digest": file.sha,
                  "x-now-size": String(file.bytes.byteLength),
                },
              });
              break;
            } catch (error) {
              const retry = error instanceof VercelError && (error.status === 0 || error.status >= 500 || error.status === 429);
              if (!retry || attempt >= 3) throw error;
              await sleep(1000 * attempt);
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, unique.length) }, worker));
      return unique.length;
    },

    /**
     * Uploads the files and creates the deployment. If Vercel reports files it's missing
     * ("missing_files"), uploads those and tries once more.
     */
    async deploy(input: { project: string; files: DeployFile[]; production: boolean; framework: FrameworkChoice; meta?: Record<string, string> }) {
      const prepared = input.files.map((f) => ({ path: f.path, bytes: f.bytes, sha: sha1(f.bytes) }));
      await api.ensureProject(input.project, input.framework === "static" ? null : input.framework === "nextjs" ? "nextjs" : undefined);
      await api.upload(prepared);
      const projectSettings =
        input.framework === "static"
          ? { framework: null }
          : input.framework === "nextjs"
            ? { framework: "nextjs" }
            : undefined;
      const body = {
        name: input.project,
        project: input.project,
        files: prepared.map((f) => ({ file: f.path, sha: f.sha, size: f.bytes.byteLength })),
        ...(input.production ? { target: "production" } : {}),
        ...(projectSettings ? { projectSettings } : {}),
        ...(input.meta ? { meta: input.meta } : {}),
      };
      const create = () => call<VercelDeployment>("POST", "/v13/deployments", { body, query: { skipAutoDetectionConfirmation: 1 } });
      try {
        return await create();
      } catch (error) {
        const missing = error instanceof VercelError && error.code === "missing_files" ? (error.details.missing as string[] | undefined) : undefined;
        if (!missing?.length) throw error;
        await api.upload(prepared, new Set(missing));
        return create();
      }
    },

    deployment(id: string) {
      return call<VercelDeployment>("GET", `/v13/deployments/${encodeURIComponent(id)}`);
    },

    /** Waits until the deployment is ready (and, for production, its addresses are assigned), failed, or time runs out. */
    async waitFor(id: string, { timeoutMs = 10 * 60_000, pollMs = 4000, onPoll }: { timeoutMs?: number; pollMs?: number; onPoll?: (deployment: VercelDeployment) => unknown } = {}) {
      const until = Date.now() + timeoutMs;
      let last = await api.deployment(id);
      for (;;) {
        const state = last.readyState;
        // A production deployment that's built but STAGED won't get its addresses by itself (the
        // project was rolled back): done, and the caller promotes it
        const done =
          state === "ERROR" ||
          state === "CANCELED" ||
          state === "BLOCKED" ||
          (state === "READY" && (last.target !== "production" || Boolean(last.aliasAssigned) || Boolean(last.aliasError) || last.readySubstate === "STAGED"));
        if (done || Date.now() >= until) return { deployment: last, finished: done };
        // Progress for the chat's deploy card: never lets a failed update stop the wait
        if (onPoll) await Promise.resolve(onPoll(last)).catch(() => {});
        await sleep(pollMs);
        last = await api.deployment(id);
      }
    },

    /**
     * The last lines of the build log (for explaining a failed build), with the project's own
     * settings and anything shaped like a key or password hidden. Give the project when it's known;
     * otherwise it's looked up from the deployment.
     */
    async buildLog(id: string, { lines = 40, project }: { lines?: number; project?: string | null } = {}) {
      const events = await call<unknown>("GET", `/v3/deployments/${encodeURIComponent(id)}/events`, { query: { builds: 1, limit: -1, direction: "forward" } });
      const list = Array.isArray(events) ? events : [];
      const raw = list
        .map((e) => {
          const ev = e as { type?: string; text?: string; payload?: { text?: string } };
          return ev.payload?.text ?? ev.text ?? "";
        })
        .join("\n")
        .replace(/\u001b\[[0-9;]*m/g, "");
      const owner = project || (await api.deployment(id).catch(() => null))?.projectId;
      const known = owner ? await projectSettingValues(owner) : [];
      const text = hideSecrets(raw, known)
        .split("\n")
        .filter((l) => l.trim());
      return text.slice(-lines).join("\n");
    },

    /** Adds or replaces environment variables (encrypted, for production, preview and development). */
    setEnv(project: string, vars: { key: string; value: string }[]) {
      return call("POST", `/v10/projects/${encodeURIComponent(project)}/env`, {
        query: { upsert: "true" },
        body: vars.map((v) => ({ key: v.key, value: v.value, type: "encrypted", target: ["production", "preview", "development"] })),
      });
    },

    /** redirectTo: send visitors of this domain on to another one (e.g. www → the main domain), with a permanent redirect. */
    addDomain(project: string, domain: string, redirectTo?: string) {
      return call<{ name: string; apexName: string; verified: boolean; redirect?: string | null; verification?: { type: string; domain: string; value: string; reason: string }[] }>(
        "POST",
        `/v10/projects/${encodeURIComponent(project)}/domains`,
        { body: redirectTo ? { name: domain, redirect: redirectTo, redirectStatusCode: 308 } : { name: domain } },
      );
    },

    projectDomain(project: string, domain: string) {
      return call<{ name: string; apexName: string; verified: boolean; verification?: { type: string; domain: string; value: string; reason: string }[] }>(
        "GET",
        `/v9/projects/${encodeURIComponent(project)}/domains/${encodeURIComponent(domain)}`,
      );
    },

    verifyDomain(project: string, domain: string) {
      return call<{ verified: boolean }>("POST", `/v9/projects/${encodeURIComponent(project)}/domains/${encodeURIComponent(domain)}/verify`);
    },

    domainConfig(domain: string) {
      return call<{ misconfigured: boolean; recommendedIPv4?: { rank: number; value: string[] }[]; recommendedCNAME?: { rank: number; value: string }[] }>(
        "GET",
        `/v6/domains/${encodeURIComponent(domain)}/config`,
      );
    },

    // ---- Project routing rules (Vercel dashboard: project → Routing). Changes are staged until promoted. ----

    /**
     * The project's routing rules, as the staged version has them (the live ones when nothing is staged).
     * unpublished: someone has changed the rules (e.g. in Vercel's dashboard) without making them live yet.
     */
    async projectRoutes(projectId: string): Promise<{ routes: ProjectRoute[]; versionId: string | null; unpublished: boolean }> {
      type Raw = { id: string; name?: string; enabled?: boolean; rawSrc?: string; rawDest?: string; route?: { src?: string; dest?: string; has?: { type: string; key?: string; value?: unknown }[] } };
      const data = await call<{ routes?: Raw[]; version?: { id?: string; isStaging?: boolean; isLive?: boolean } }>("GET", `/v1/projects/${encodeURIComponent(projectId)}/routes`);
      return {
        routes: (data?.routes ?? []).map((r) => ({
          id: r.id,
          name: r.name ?? "",
          enabled: r.enabled !== false,
          src: r.rawSrc ?? r.route?.src ?? null,
          dest: r.rawDest ?? r.route?.dest ?? null,
          hosts: (r.route?.has ?? []).filter((h) => h.type === "host" && typeof h.value === "string").map((h) => (h.value as string).toLowerCase()),
        })),
        versionId: data?.version?.id ?? null,
        unpublished: data?.version?.isStaging === true && data.version.isLive !== true,
      };
    },

    /** Adds a rewrite rule at the top of the project's rules (staged: promote the returned version to make it live). */
    async addProjectRewrite(projectId: string, rule: { name: string; description?: string; src: string; dest: string; host?: string }) {
      const data = await call<{ route?: { id?: string }; version?: { id?: string } }>("POST", `/v1/projects/${encodeURIComponent(projectId)}/routes`, {
        body: {
          route: {
            name: rule.name,
            ...(rule.description ? { description: rule.description } : {}),
            enabled: true,
            srcSyntax: "path-to-regexp",
            route: { src: rule.src, dest: rule.dest, ...(rule.host ? { has: [{ type: "host", value: rule.host }] } : {}) },
          },
          position: { placement: "start" },
        },
      });
      if (!data?.route?.id) throw new VercelError("Vercel didn't say which routing rule it added.", 502, "no_route_id");
      return { id: data.route.id, versionId: data.version?.id ?? null };
    },

    /** Removes rules (staged: promote the returned version to make it live). */
    async deleteProjectRoutes(projectId: string, routeIds: string[]) {
      const data = await call<{ deletedCount?: number; version?: { id?: string } }>("DELETE", `/v1/projects/${encodeURIComponent(projectId)}/routes`, { body: { routeIds } });
      return { deleted: data?.deletedCount ?? 0, versionId: data?.version?.id ?? null };
    },

    /** promote: makes a staged version of the rules live; discard: throws the staged changes away. */
    routeVersion(projectId: string, versionId: string, action: "promote" | "discard" | "restore") {
      return call<{ version?: { id?: string; isLive?: boolean } }>("POST", `/v1/projects/${encodeURIComponent(projectId)}/routes/versions`, { body: { id: versionId, action } });
    },
  };
  return api;
}

export type VercelApi = ReturnType<typeof createVercelApi>;

// ---- Preparing what gets deployed ----

/** Vercel project names: lowercase letters, digits, dots, dashes and underscores, up to 100 characters. */
export function projectName(raw: string) {
  const name = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 100)
    .replace(/[-._]+$/g, "");
  if (!name) throw new Error("Give the Vercel project a name with letters or numbers, e.g. acme-website.");
  return name;
}

/** The address people should use: the shortest *.vercel.app alias for production, else the deployment's own URL. */
export function publicUrl(deployment: VercelDeployment) {
  const aliases = (deployment.alias ?? []).filter(Boolean);
  const vercelApp = aliases.filter((a) => a.endsWith(".vercel.app")).sort((a, b) => a.length - b.length)[0];
  const host = deployment.target === "production" ? (vercelApp ?? aliases[0] ?? deployment.url) : deployment.url;
  return `https://${host.replace(/^https?:\/\//, "")}`;
}

const LIMITS = { files: 5000, fileBytes: 50 * 1024 * 1024, totalBytes: 150 * 1024 * 1024 };

/** Folders and files never uploaded from an app's source: dependencies, build output, git and secrets. */
export function skipSourcePath(path: string) {
  const parts = path.split("/");
  const name = parts[parts.length - 1];
  if (parts.some((p) => ["node_modules", ".next", ".git", ".vercel", ".turbo", ".cache", "__MACOSX"].includes(p))) return true;
  if (name === ".DS_Store") return true;
  // Secrets stay out of the upload: settings go in through Baba's secure box (Vercel environment variables)
  if (/^\.env(\..+)?$/.test(name) && !/^\.env\.(example|sample|template)$/.test(name)) return true;
  return false;
}

function cleanPath(raw: string) {
  const path = raw.replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!path || path.startsWith("/") || path.includes("\0") || path.split("/").some((p) => p === ".." || p === "")) return null;
  return path;
}

/**
 * Opens an app's source zip for Vercel to build: drops dependencies, build output and .env files,
 * uses the folder holding package.json as the root, and works out the framework.
 */
export function readSourceZip(zip: Uint8Array): { files: DeployFile[]; framework: FrameworkChoice; skippedSecrets: string[] } {
  let entries: Record<string, Uint8Array>;
  let declared = 0;
  let count = 0;
  try {
    entries = unzipSync(zip, {
      filter: (f) => {
        if (f.name.endsWith("/") || skipSourcePath(f.name)) return false;
        if (++count > LIMITS.files) throw new Error("too many files");
        if (f.originalSize > LIMITS.fileBytes) throw new Error(`too big: ${f.name}`);
        declared += f.originalSize;
        if (declared > LIMITS.totalBytes) throw new Error("too large");
        return true;
      },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    if (reason === "too many files") throw new Error(`The app has more than ${LIMITS.files} files (without node_modules). Leave out generated files and zip it again.`);
    if (reason === "too large") throw new Error("The app is larger than 150 MB (without node_modules). Leave out build output and large media, then zip it again.");
    if (reason.startsWith("too big: ")) throw new Error(`${reason.slice(9)} is larger than 50 MB. Leave it out or shrink it.`);
    throw new Error("The zip file couldn't be opened.");
  }
  const skippedSecrets = secretFilesIn(zip);
  let files = Object.entries(entries)
    .map(([name, bytes]) => ({ path: cleanPath(name), bytes }))
    .filter((f): f is DeployFile => f.path !== null);
  // Everything inside one folder (e.g. "acme-app/package.json"): use that folder as the root
  if (!files.some((f) => f.path === "package.json")) {
    const pkg = files.filter((f) => f.path.endsWith("/package.json")).sort((a, b) => a.path.split("/").length - b.path.split("/").length)[0];
    if (pkg) {
      const root = pkg.path.slice(0, -"package.json".length);
      files = files.filter((f) => f.path.startsWith(root)).map((f) => ({ ...f, path: f.path.slice(root.length) }));
    }
  }
  const pkgFile = files.find((f) => f.path === "package.json");
  if (!pkgFile) throw new Error("No package.json found in the zip. An app package needs its package.json (a finished static site is deployed with site_id instead).");
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };
  try {
    pkg = JSON.parse(new TextDecoder().decode(pkgFile.bytes));
  } catch {
    throw new Error("package.json isn't valid JSON. Fix it and zip the app again.");
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (!pkg.scripts?.build) throw new Error('package.json has no "build" script, so Vercel can\'t build the app. Add one (e.g. "next build").');
  return { files, framework: deps.next ? "nextjs" : "auto", skippedSecrets };
}

/** Names of .env files left out of a source zip (so Baba can say which settings need the secure box). */
export function secretFilesIn(zip: Uint8Array) {
  const names: string[] = [];
  try {
    unzipSync(zip, {
      filter: (f) => {
        const name = f.name.split("/").pop() ?? "";
        if (/^\.env(\..+)?$/.test(name) && !/^\.env\.(example|sample|template)$/.test(name) && !f.name.includes("node_modules/")) names.push(f.name);
        return false;
      },
    });
  } catch {
    // The real read reports zip problems
  }
  return names;
}

/** Environment variable names Vercel accepts. */
export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/;

const text = (input: Record<string, unknown>, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

export type VercelEnvVariable = { key: string; description: string; secret: boolean; value?: string };

/** Checks vercel_request_env's input: which settings the secure box asks for. */
export function vercelEnvRequest(input: Record<string, unknown>): { project: string; variables: VercelEnvVariable[] } | { error: string } {
  let project: string;
  try {
    project = projectName(text(input, "project_name"));
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Give a project name." };
  }
  const raw = Array.isArray(input.variables) ? input.variables : [];
  const variables: VercelEnvVariable[] = [];
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== "object") continue;
    const v = item as Record<string, unknown>;
    const key = text(v, "key");
    if (!ENV_KEY.test(key)) return { error: `"${key}" isn't a valid setting name. Use letters, numbers and _ (like DATABASE_URL).` };
    if (variables.some((x) => x.key === key)) continue;
    // Anything that isn't clearly public is treated as a secret: a hidden box, and never filled in by Baba
    const secret = v.secret !== false && !key.startsWith("NEXT_PUBLIC_");
    const value = !secret && typeof v.value === "string" ? v.value.slice(0, 2000) : undefined;
    variables.push({ key, description: text(v, "description").slice(0, 300), secret, ...(value ? { value } : {}) });
  }
  if (!variables.length) return { error: "List the settings the app needs in variables: [{key, description, secret}]." };
  return { project, variables };
}


/** "https://acme.vercel.app/x" -> "https://acme.vercel.app" (the form of a browser's Origin header); null if it isn't an address. */
export function originOf(address: string) {
  try {
    const url = new URL(address);
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * The addresses where a Baba website is on Vercel (its .vercel.app address and any own domain), from
 * the deployments Baba recorded. After a form is sent, the visitor may be sent back to one of these.
 */
export function vercelSiteOrigins(deployments: { siteId?: string; url: string; origins?: string[] }[] | undefined, siteId: string) {
  const origins = new Set<string>();
  for (const d of deployments ?? []) {
    if (d.siteId !== siteId) continue;
    for (const address of [d.url, ...(d.origins ?? [])]) {
      const origin = originOf(address);
      if (origin) origins.add(origin);
    }
  }
  return [...origins];
}

/** Adds clean addresses (/about serves about.html, as Next.js static exports link) unless the site has its own vercel.json. */
export function withStaticConfig(files: DeployFile[]) {
  if (files.some((f) => f.path === "vercel.json")) return files;
  return [...files, { path: "vercel.json", bytes: new TextEncoder().encode(JSON.stringify({ cleanUrls: true, trailingSlash: false }, null, 2)) }];
}

// ---- Deploying and domains, as Baba reports them ----

export type DeploymentRun =
  | { ready: true; failed: false; url: string; deploymentId: string; text: string }
  | { ready: false; failed: boolean; url: string; deploymentId: string; text: string };

/** Where a deployment is, for the deploy card (READY on production waits for its address first). */
export function deployPhase(d: Pick<VercelDeployment, "readyState" | "target" | "aliasAssigned" | "aliasError">): DeployProgress["phase"] {
  switch (d.readyState) {
    case "READY":
      return d.target === "production" && !d.aliasAssigned && !d.aliasError ? "finishing" : "ready";
    case "BUILDING":
      return "building";
    case "ERROR":
    case "BLOCKED":
      return "failed";
    case "CANCELED":
      return "canceled";
    default:
      return "queued"; // QUEUED, INITIALIZING
  }
}

/** The last few lines of a build log, cleaned up for the deploy card. */
export function cardLines(log: string, count = 6) {
  return log
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.trim())
    .slice(-count)
    .map((l) => (l.length > 220 ? `${l.slice(0, 220)}…` : l));
}

/** Deploys, waits for Vercel to finish, and says what happened (with the end of the build log when it fails). */
export async function runDeployment(
  api: VercelApi,
  input: {
    project: string;
    files: DeployFile[];
    production: boolean;
    framework: FrameworkChoice;
    meta?: Record<string, string>;
    notes?: string[];
    timeoutMs?: number;
    pollMs?: number;
    /** Called as the deploy moves along (for the chat's live deploy card). */
    onProgress?: (progress: DeployProgress) => void;
    /** When the deploy started (the card's timer), if before this call. */
    startedAt?: number;
    /** A deployment already created (e.g. by api.rebuild, or started earlier): only waits for it. */
    created?: VercelDeployment;
  },
): Promise<DeploymentRun> {
  let progress: DeployProgress = {
    phase: "uploading",
    project: input.project,
    production: input.production,
    startedAt: input.startedAt ?? Date.now(),
    updatedAt: Date.now(),
    files: input.files.length,
    lines: [],
  };
  const report = (patch: Partial<DeployProgress>) => {
    if (!input.onProgress) return;
    progress = { ...progress, ...patch, updatedAt: Date.now() };
    try {
      input.onProgress(progress);
    } catch {
      // The card is extra: never stops the deploy
    }
  };
  report({});
  const created = input.created ?? (await api.deploy(input));
  report({ phase: deployPhase(created), url: `https://${created.url}`, inspectorUrl: created.inspectorUrl ?? undefined });
  let polls = 0;
  const project = created.projectId ?? input.project;
  const waited = await api.waitFor(created.id, {
    timeoutMs: input.timeoutMs ?? 12 * 60_000,
    pollMs: input.pollMs,
    onPoll: async (d) => {
      if (!input.onProgress) return;
      const phase = deployPhase(d);
      // The build log every other check while it builds (a few seconds apart)
      const lines = phase === "building" && polls++ % 2 === 0 ? cardLines(await api.buildLog(created.id, { lines: 12, project }).catch(() => "")) : undefined;
      report({ phase, inspectorUrl: d.inspectorUrl ?? progress.inspectorUrl, ...(lines?.length ? { lines } : {}) });
    },
  });
  let { deployment } = waited;
  const { finished } = waited;
  // Built but not serving production (the project was rolled back): make it live, as asked
  if (finished && input.production && deployment.readyState === "READY" && deployment.readySubstate === "STAGED") {
    report({ phase: "finishing" });
    deployment = await promoteAndWait(api, deployment.projectId ?? input.project, created.id, input.pollMs);
  }
  const current = { ...created, ...deployment };
  const url = publicUrl(current);
  const base = { url, deploymentId: created.id };
  if (!finished) {
    report({ phase: "timeout", url });
    return {
      ...base,
      ready: false,
      failed: false,
      text: `Vercel is still building "${input.project}" (deployment ${created.id}). Check again in a few minutes with vercel_deployment_status; it will be at ${url} once ready.`,
    };
  }
  if (current.readyState !== "READY") {
    const log = await api.buildLog(created.id, { project }).catch(() => "");
    report({ phase: deployPhase(current), message: current.errorMessage ?? undefined, lines: cardLines(log, 8) });
    return {
      ...base,
      ready: false,
      failed: true,
      text: [
        `The Vercel ${current.readyState === "CANCELED" ? "deployment was cancelled" : "build failed"} for "${input.project}" (deployment ${created.id}).`,
        current.errorMessage ? `Vercel says: ${current.errorMessage}` : "",
        log ? `End of the build log:\n${log}` : "",
        "Fix the cause in the app (the Website Builder can run `npm run build` in the sandbox to reproduce it), zip it again and call vercel_deploy again. If a setting is missing, use vercel_request_env.",
      ]
        .filter(Boolean)
        .join("\n\n"),
    };
  }
  report({ phase: "ready", url, message: current.aliasError?.message ?? undefined });
  return {
    ...base,
    ready: true,
    failed: false,
    text: [
      `Done: "${input.project}" is on Vercel at ${url}${input.production ? "" : " (a test address: Vercel asks visitors to sign in to Vercel unless the project's Deployment Protection is turned off)"}.`,
      current.aliasError?.message ? `Vercel couldn't assign every address: ${current.aliasError.message}` : "",
      ...(input.notes ?? []),
      input.production ? "To use the user's own domain, call vercel_add_domain (needs their approval)." : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

/**
 * Promotes a production deployment and waits (up to a minute) until it serves the project's
 * domains. Returns the deployment as Vercel last reported it.
 */
export async function promoteAndWait(api: VercelApi, projectId: string, deploymentId: string, pollMs = 3000) {
  await api.promote(projectId, deploymentId);
  const until = Date.now() + 60_000;
  let last = await api.deployment(deploymentId);
  while (!(last.aliasAssigned || last.aliasError || last.readySubstate === "PROMOTED") && Date.now() < until) {
    await new Promise((r) => setTimeout(r, pollMs));
    last = await api.deployment(deploymentId);
  }
  return last;
}

const DOMAIN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export function cleanDomain(raw: string) {
  const domain = raw.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].replace(/\.$/, "");
  if (!DOMAIN.test(domain) || domain.endsWith(".vercel.app")) throw new Error("Give a domain the user owns, like example.co.uk or www.example.co.uk.");
  return domain;
}

export type DomainInfo = { apexName: string; verified: boolean; verification?: { type: string; domain: string; value: string }[] };
export type DnsRecord = { type: "A" | "CNAME" | "TXT"; name: string; value: string; why: "site" | "verify" };

/** Vercel's long-standing addresses, used only if it doesn't give this domain its own recommendation. */
export const VERCEL_FALLBACK = { ipv4: "76.76.21.21", cname: "cname.vercel-dns.com" };

/** The record name inside the zone: "@" for the domain itself, "www" for www.example.com. */
export function recordName(domain: string, apexName: string) {
  return domain === apexName ? "@" : domain.endsWith(`.${apexName}`) ? domain.slice(0, -(apexName.length + 1)) : domain;
}

/** The DNS records this domain needs for Vercel, from Vercel's own recommendation for it. */
export async function vercelDnsRecords(api: VercelApi, domain: string, info: DomainInfo) {
  const config = await api.domainConfig(domain).catch(() => null);
  const apexName = info.apexName || domain;
  const ipv4 = [...(config?.recommendedIPv4 ?? [])].sort((a, b) => a.rank - b.rank)[0]?.value ?? [];
  const cname = [...(config?.recommendedCNAME ?? [])].sort((a, b) => a.rank - b.rank)[0]?.value;
  const records: DnsRecord[] = [];
  if (domain === apexName) {
    for (const ip of ipv4.length ? ipv4 : [VERCEL_FALLBACK.ipv4]) records.push({ type: "A", name: "@", value: ip, why: "site" });
  } else {
    records.push({ type: "CNAME", name: recordName(domain, apexName), value: (cname ?? VERCEL_FALLBACK.cname).replace(/\.$/, ""), why: "site" });
  }
  if (!info.verified) {
    for (const v of info.verification ?? []) {
      if (v.type === "TXT" || v.type === "A" || v.type === "CNAME") records.push({ type: v.type, name: recordName(v.domain, apexName), value: v.value, why: "verify" });
    }
  }
  return { apexName, records, misconfigured: config?.misconfigured ?? true };
}

/** DNS records to add at the domain's registrar, as plain steps. */
export async function dnsAdvice(api: VercelApi, domain: string, info: DomainInfo) {
  const { records, misconfigured } = await vercelDnsRecords(api, domain, info);
  const lines = records.map((r) => `- Type ${r.type}, name ${r.name}, value ${r.value}${r.why === "verify" ? " (proves the domain is theirs)" : ""}`);
  return { misconfigured, records: lines.join("\n") };
}

export async function domainAddedText(api: VercelApi, project: string, domain: string, info: DomainInfo) {
  const advice = await dnsAdvice(api, domain, info);
  if (info.verified && !advice.misconfigured) return `${domain} is connected to "${project}" and working: https://${domain}`;
  return [
    `${domain} is added to the Vercel project "${project}". To make it work, the user adds these at their domain provider (where they bought the domain), in its DNS settings:`,
    advice.records,
    "DNS changes usually work within an hour (sometimes up to 48 hours). Vercel then sets up the secure https certificate by itself. Use vercel_check_domain to check later.",
    domain === (info.apexName || domain) ? `Tip: add www.${domain} too (vercel_add_domain) so both addresses work.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function domainCheckText(api: VercelApi, domain: string, info: DomainInfo) {
  const advice = await dnsAdvice(api, domain, info);
  if (info.verified && !advice.misconfigured) return `${domain} is working: https://${domain} (Vercel handles the https certificate).`;
  return `${domain} isn't working yet. These DNS records are still needed (or haven't spread yet):\n${advice.records}`;
}

// ---- A website under a path of another project's domain (example.com/shop) ----

/** Baba names its routing rules "baba-path <host><path>", so it finds (and only ever removes) its own. */
export const pathRuleName = (host: string, path: string) => `baba-path ${host}${path}`;

/**
 * The two rules on the domain's own project that send <host><path> and everything under it to the
 * website's project, where a copy of the site lives under the same path. Without a trailing slash, as
 * Baba's Vercel sites have trailingSlash: false (a slash there would bounce between the two).
 */
export function pathRewrites(host: string, path: string, targetHost: string) {
  const name = pathRuleName(host, path);
  const description = `Added by Baba: shows the website from ${targetHost} at ${host}${path}`;
  return [
    { name, description, src: path, dest: `https://${targetHost}${path}`, host },
    { name, description, src: `${path}/:path*`, dest: `https://${targetHost}${path}/:path*`, host },
  ];
}

/** Rules someone else made that already decide what <host><path> shows (for any host, or this one). */
export function pathRuleClashes(routes: ProjectRoute[], host: string, path: string) {
  const ours = pathRuleName(host, path);
  return routes.filter((r) => {
    if (r.name === ours || !r.enabled || !r.src) return false;
    if (r.hosts.length && !r.hosts.includes(host)) return false;
    const src = r.src.replace(/^\^/, "");
    if (!src.startsWith(path)) return false;
    const next = src.charAt(path.length);
    return next === "" || next === "/" || next === "(" || next === "$" || next === "?" || next === ":";
  });
}

/** The project serving a domain (its production addresses), or null. */
export function projectForDomain<T extends { productionDomains: string[] }>(projects: T[], host: string) {
  return projects.find((p) => p.productionDomains.some((d) => d.toLowerCase() === host)) ?? null;
}

