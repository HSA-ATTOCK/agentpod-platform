import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { skipSourcePath, type DeployFile, type FrameworkChoice } from "./vercel-api";

/**
 * GitHub REST API client for Baba's GitHub connection (a personal access token: fine-grained, or
 * classic with the "repo" scope). Endpoints follow GitHub's REST docs (API version 2022-11-28):
 * - GET  /user, /user/repos, /user/orgs, /repos/:o/:r           who and what the token can reach
 * - POST /user/repos, /orgs/:org/repos                           new repository (auto_init: a first commit)
 * - GET  /repos/:o/:r/contents/:path?ref=                        a file (base64) or a folder listing
 * - GET  /repos/:o/:r/git/trees/:sha?recursive=1                 every file at a commit
 * - Git data: GET git/ref/heads/:b, git/commits/:sha; POST git/blobs, git/trees, git/commits; PATCH git/refs/heads/:b
 *   → many files in ONE commit (unchanged files aren't uploaded again: their blob ids are worked out here)
 * - PUT  /repos/:o/:r/contents/:path                             the first file of an empty repository
 * - POST /repos/:o/:r/git/refs                                   a new branch
 * - issues, pulls (+ /files, /merge), commits, compare, branches, releases
 * - GET  /repos/:o/:r/zipball/:ref                               the code as a zip (for copying it to a host)
 * No "server-only" import: the unit tests drive this file with a fake GitHub.
 */

export const GITHUB_API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export type GitHubUser = { login: string; name: string | null; email: string | null; id: number };
export type GitHubRepo = {
  id: number;
  fullName: string;
  owner: string;
  name: string;
  private: boolean;
  defaultBranch: string;
  url: string;
  description: string | null;
  pushedAt: string | null;
  canPush: boolean;
  archived: boolean;
};
export type RepoRef = { owner: string; repo: string };
export type PushFile = { path: string; bytes: Uint8Array };

type Options = { fetch?: typeof fetch; baseUrl?: string; sleep?: (ms: number) => Promise<void> };
type RawRepo = {
  id: number;
  full_name: string;
  name: string;
  owner?: { login?: string };
  private?: boolean;
  default_branch?: string;
  html_url?: string;
  description?: string | null;
  pushed_at?: string | null;
  permissions?: { push?: boolean; admin?: boolean };
  archived?: boolean;
};

const toRepo = (r: RawRepo): GitHubRepo => ({
  id: r.id,
  fullName: r.full_name,
  owner: r.owner?.login ?? r.full_name.split("/")[0],
  name: r.name,
  private: r.private === true,
  defaultBranch: r.default_branch || "main",
  url: r.html_url ?? `https://github.com/${r.full_name}`,
  description: r.description ?? null,
  pushedAt: r.pushed_at ?? null,
  canPush: r.permissions ? r.permissions.push === true || r.permissions.admin === true : true,
  archived: r.archived === true,
});

/** Plain-English reasons for GitHub's errors (never the token). */
function friendly(status: number, message: string, errors: string[]) {
  const detail = [message, ...errors].filter(Boolean).join(" ").slice(0, 300);
  if (status === 401) return "GitHub refused the token (it may be wrong, expired or revoked). Reconnect GitHub with a new token.";
  if (status === 403 && /rate limit/i.test(detail)) return "GitHub's limit on requests was reached. Wait a few minutes and try again.";
  if (status === 403)
    return `The GitHub token isn't allowed to do this (${detail || "forbidden"}). Give the token the right access (fine-grained token: this repository with Contents, Issues, Pull requests and, to make repositories, Administration set to "Read and write"; classic token: the "repo" scope), then reconnect.`;
  if (status === 404) return "GitHub says it isn't there, or the token can't see it (a private repository the token wasn't given). Check the name and the token's repository access.";
  if (status === 409 && /empty/i.test(detail)) return "That repository is empty.";
  if (status === 422) return `GitHub didn't accept it: ${detail || "invalid request"}.`;
  if (status === 429) return "GitHub's limit on requests was reached. Wait a few minutes and try again.";
  if (status >= 500) return "GitHub had a problem (its servers answered with an error). Try again in a minute.";
  return `GitHub answered ${status}${detail ? `: ${detail}` : ""}.`;
}

/** "owner/name", "https://github.com/owner/name(.git)" or just "name" (then `defaultOwner`). */
export function parseRepo(raw: string, defaultOwner?: string): RepoRef {
  const text = raw
    .trim()
    .replace(/^git@github\.com:/i, "")
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  const parts = text.split("/").filter(Boolean);
  const valid = (s: string) => /^[A-Za-z0-9_.-]{1,100}$/.test(s) && s !== "." && s !== "..";
  if (parts.length === 1 && defaultOwner && valid(parts[0])) return { owner: defaultOwner, repo: parts[0] };
  if (parts.length >= 2 && /^[A-Za-z0-9-]{1,39}$/.test(parts[0]) && valid(parts[1])) return { owner: parts[0], repo: parts[1] };
  throw new GitHubError(`"${raw}" isn't a GitHub repository. Use owner/name, e.g. annsbakery/website.`, 400);
}

/** A name GitHub accepts for a new repository: letters, numbers, - _ . (spaces become -). */
export function repoName(raw: string) {
  const name = raw
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9_.-]/g, "")
    .replace(/^[.-]+/, "")
    .slice(0, 100);
  if (!name || name === "." || name === "..") throw new GitHubError("Give the repository a name (letters, numbers, - _ .).", 400);
  return name;
}

/** A branch name git accepts (the common rules). */
export function cleanBranch(raw: string) {
  const b = raw.trim().replace(/^refs\/heads\//, "");
  if (!b || b.length > 200 || /(^[/.-])|([/.]$)|\.\.|\/\/|@\{|[\s~^:?*[\\\x00-\x1f\x7f]|\.lock$/.test(b)) throw new GitHubError(`"${raw}" isn't a valid branch name.`, 400);
  return b;
}

/** A file path inside a repository (no leading /, no .., no .git). */
export function cleanRepoPath(raw: string) {
  const path = raw.replace(/\\/g, "/").replace(/^\.?\/+/, "");
  if (!path || path.length > 400 || path.includes("\0") || path.split("/").some((p) => p === "" || p === "." || p === ".." || p.toLowerCase() === ".git")) return null;
  return path;
}

/** Git's id for a file's content (so unchanged files aren't uploaded again). */
export function gitBlobSha(bytes: Uint8Array) {
  return createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
}

const LIMITS = { files: 5000, fileBytes: 50 * 1024 * 1024, totalBytes: 100 * 1024 * 1024 };

/** Checks what will be pushed: sizes, paths, and no secret files. Returns the clean list. */
export function checkPushFiles(files: PushFile[]) {
  if (!files.length) throw new GitHubError("There are no files to put on GitHub.", 400);
  if (files.length > LIMITS.files) throw new GitHubError(`Too many files (${files.length}; ${LIMITS.files} at most). Leave out generated files.`, 400);
  let total = 0;
  const seen = new Set<string>();
  const out: PushFile[] = [];
  const skipped: string[] = [];
  for (const f of files) {
    const path = cleanRepoPath(f.path);
    if (!path) throw new GitHubError(`"${f.path}" isn't a valid file path.`, 400);
    // Dependencies, build output and .env files never go to GitHub (settings go in the host's secure settings)
    if (skipSourcePath(path)) {
      skipped.push(path);
      continue;
    }
    if (f.bytes.byteLength > LIMITS.fileBytes) throw new GitHubError(`${path} is larger than 50 MB; GitHub won't take it in a normal commit. Leave it out or shrink it.`, 400);
    total += f.bytes.byteLength;
    if (total > LIMITS.totalBytes) throw new GitHubError("The files add up to more than 100 MB. Leave out large media or build output.", 400);
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, bytes: f.bytes });
  }
  if (!out.length) throw new GitHubError("Nothing left to put on GitHub (only dependencies, build output or secret files).", 400);
  return { files: out, skipped };
}

/**
 * The files in a zip (a chat's output, or a repository's zipball): one shared top folder is removed,
 * and dependencies, build output and .env files are left out.
 */
export function readCodeZip(zip: Uint8Array): { files: DeployFile[]; skipped: string[] } {
  let entries: Record<string, Uint8Array>;
  let count = 0;
  let declared = 0;
  const skipped: string[] = [];
  try {
    entries = unzipSync(zip, {
      filter: (f) => {
        if (f.name.endsWith("/")) return false;
        if (skipSourcePath(f.name)) {
          if (/(^|\/)\.env/.test(f.name)) skipped.push(f.name);
          return false;
        }
        if (++count > LIMITS.files) throw new Error("too many files");
        declared += f.originalSize;
        if (f.originalSize > LIMITS.fileBytes || declared > LIMITS.totalBytes) throw new Error("too large");
        return true;
      },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    if (reason === "too many files") throw new GitHubError(`The zip has more than ${LIMITS.files} files. Leave out generated files.`, 400);
    if (reason === "too large") throw new GitHubError("The zip is too large (100 MB in all, 50 MB per file at most).", 400);
    throw new GitHubError("The zip file couldn't be opened.", 400);
  }
  let files = Object.entries(entries)
    .map(([name, bytes]) => ({ path: cleanRepoPath(name), bytes }))
    .filter((f): f is DeployFile => f.path !== null);
  // Everything inside one folder ("acme-site/index.html", or GitHub's "owner-repo-sha/"): that folder is the root
  const tops = new Set(files.map((f) => (f.path.includes("/") ? f.path.split("/")[0] : "")));
  if (files.length && tops.size === 1 && !tops.has("")) {
    const root = `${[...tops][0]}/`;
    files = files.map((f) => ({ ...f, path: f.path.slice(root.length) }));
  }
  return { files, skipped };
}

/** How a host should treat a repository's code: an app to build (package.json with a build script) or a finished static site. */
export function codeKind(files: DeployFile[]): FrameworkChoice {
  const pkg = files.find((f) => f.path === "package.json");
  if (!pkg) return "static";
  try {
    const json = JSON.parse(new TextDecoder().decode(pkg.bytes)) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    if (!json.scripts?.build) return "static";
    return { ...json.dependencies, ...json.devDependencies }.next ? "nextjs" : "auto";
  } catch {
    return "static";
  }
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
/** Text worth showing (not a picture or other binary). */
export const looksText = (bytes: Uint8Array) => !bytes.subarray(0, 8000).includes(0);

export function createGitHubApi(token: string, options: Options = {}) {
  const doFetch = options.fetch ?? fetch;
  const base = (options.baseUrl ?? GITHUB_API).replace(/\/+$/, "");
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  async function raw(method: string, path: string, { query = {}, body, accept }: { query?: Record<string, string | number | undefined>; body?: object; accept?: string } = {}) {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await doFetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: accept ?? "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "Baba",
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        if (attempt < 3) {
          await sleep(1000 * attempt);
          continue;
        }
        throw new GitHubError(`Couldn't reach GitHub: ${error instanceof Error ? error.message : "no answer"}.`, 0);
      }
      // GitHub sometimes answers 502/503 under load: try twice more
      if (response.status >= 500 && attempt < 3) {
        await sleep(1000 * attempt);
        continue;
      }
      return response;
    }
  }

  async function call<T>(method: string, path: string, opts: { query?: Record<string, string | number | undefined>; body?: object } = {}): Promise<T> {
    const response = await raw(method, path, opts);
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) {
      const d = (data ?? {}) as { message?: string; errors?: ({ message?: string; code?: string; field?: string } | string)[] };
      const errors = (d.errors ?? []).map((e) => (typeof e === "string" ? e : e.message || [e.field, e.code].filter(Boolean).join(" "))).filter(Boolean) as string[];
      throw new GitHubError(friendly(response.status, typeof d.message === "string" ? d.message : "", errors), response.status);
    }
    return data as T;
  }

  const r = (ref: RepoRef) => `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  const pathPart = (path: string) => path.split("/").map(encodeURIComponent).join("/");

  const api = {
    async user(): Promise<GitHubUser & { scopes: string[] | null }> {
      const response = await raw("GET", "/user");
      const text = await response.text();
      if (!response.ok) throw new GitHubError(friendly(response.status, "", []), response.status);
      const u = JSON.parse(text) as { login: string; name?: string | null; email?: string | null; id: number };
      // Classic tokens list their scopes; fine-grained ones don't (null)
      const header = response.headers.get("x-oauth-scopes");
      return { login: u.login, name: u.name ?? null, email: u.email ?? null, id: u.id, scopes: header === null ? null : header.split(",").map((s) => s.trim()).filter(Boolean) };
    },

    async orgs() {
      const data = await call<{ login: string }[]>("GET", "/user/orgs", { query: { per_page: 100 } });
      return data.map((o) => o.login);
    },

    /** The repositories the token can reach, most recently changed first. */
    async repos(limit = 30) {
      const data = await call<RawRepo[]>("GET", "/user/repos", { query: { per_page: Math.min(100, limit), sort: "pushed", affiliation: "owner,collaborator,organization_member" } });
      return data.map(toRepo);
    },

    async repo(ref: RepoRef) {
      return toRepo(await call<RawRepo>("GET", r(ref)));
    },

    /** null when there's no such repository (or the token can't see it). */
    async findRepo(ref: RepoRef) {
      try {
        return await api.repo(ref);
      } catch (error) {
        if (error instanceof GitHubError && error.status === 404) return null;
        throw error;
      }
    },

    /** A new repository (with a first commit, so files can be added straight away). */
    async createRepo(input: { name: string; description?: string; private: boolean; org?: string | null }) {
      const body = { name: repoName(input.name), description: input.description?.slice(0, 350) || undefined, private: input.private, auto_init: true };
      const data = await call<RawRepo>("POST", input.org ? `/orgs/${encodeURIComponent(input.org)}/repos` : "/user/repos", { body });
      return toRepo(data);
    },

    /** A file's bytes, or a folder's entries. */
    async contents(ref: RepoRef, path: string, at?: string): Promise<{ kind: "file"; path: string; size: number; bytes: Uint8Array; sha: string } | { kind: "dir"; entries: { path: string; type: string; size: number }[] }> {
      type Entry = { type: string; path: string; size: number; sha: string; content?: string; encoding?: string };
      const data = await call<Entry | Entry[]>("GET", `${r(ref)}/contents/${pathPart(path)}`, { query: { ref: at } });
      if (Array.isArray(data)) return { kind: "dir", entries: data.map((e) => ({ path: e.path, type: e.type, size: e.size })) };
      if (data.type !== "file") return { kind: "dir", entries: [{ path: data.path, type: data.type, size: data.size }] };
      // Files over 1 MB come without content: read the blob instead
      if (!data.content && data.size > 0) {
        const blob = await call<{ content: string }>("GET", `${r(ref)}/git/blobs/${data.sha}`);
        return { kind: "file", path: data.path, size: data.size, sha: data.sha, bytes: new Uint8Array(Buffer.from(blob.content, "base64")) };
      }
      return { kind: "file", path: data.path, size: data.size, sha: data.sha, bytes: new Uint8Array(Buffer.from(data.content ?? "", "base64")) };
    },

    /** Every file at a branch, tag or commit (truncated: GitHub's list was cut short, over ~100,000 entries). */
    async tree(ref: RepoRef, at: string) {
      const data = await call<{ sha: string; truncated?: boolean; tree: { path: string; type: string; size?: number; sha: string; mode: string }[] }>("GET", `${r(ref)}/git/trees/${encodeURIComponent(at)}`, { query: { recursive: 1 } });
      return { sha: data.sha, truncated: data.truncated === true, files: data.tree.filter((t) => t.type === "blob").map((t) => ({ path: t.path, size: t.size ?? 0, sha: t.sha, mode: t.mode })) };
    },

    /** The commit a branch points at, or null when the branch doesn't exist (or the repository is empty). */
    async branchHead(ref: RepoRef, branch: string) {
      try {
        const data = await call<{ object: { sha: string } }>("GET", `${r(ref)}/git/ref/heads/${pathPart(branch)}`);
        return data.object.sha;
      } catch (error) {
        if (error instanceof GitHubError && (error.status === 404 || error.status === 409)) return null;
        throw error;
      }
    },

    async commitTree(ref: RepoRef, sha: string) {
      const data = await call<{ tree: { sha: string } }>("GET", `${r(ref)}/git/commits/${encodeURIComponent(sha)}`);
      return data.tree.sha;
    },

    async branches(ref: RepoRef) {
      const data = await call<{ name: string; commit: { sha: string }; protected?: boolean }[]>("GET", `${r(ref)}/branches`, { query: { per_page: 100 } });
      return data.map((b) => ({ name: b.name, sha: b.commit.sha, protected: b.protected === true }));
    },

    async createBranch(ref: RepoRef, name: string, fromSha: string) {
      await call("POST", `${r(ref)}/git/refs`, { body: { ref: `refs/heads/${cleanBranch(name)}`, sha: fromSha } });
    },

    /**
     * Puts files on a branch as ONE commit. mode "replace": the branch then holds exactly these files
     * (others are removed; a website or app pushed again). mode "merge": these files are added or
     * changed, `remove` paths are deleted, everything else stays.
     * Returns the new commit, the one before (for undo), and what changed. Nothing changed: no commit.
     */
    async pushFiles(ref: RepoRef, input: { branch: string; message: string; files: PushFile[]; mode: "replace" | "merge"; remove?: string[] }) {
      const branch = cleanBranch(input.branch);
      let parent = await api.branchHead(ref, branch);
      if (!parent) {
        // A branch that doesn't exist yet in a repository with commits: start it from the default branch
        const info = await api.repo(ref);
        const fromDefault = info.defaultBranch !== branch ? await api.branchHead(ref, info.defaultBranch) : null;
        if (fromDefault) {
          await api.createBranch(ref, branch, fromDefault);
          parent = fromDefault;
        } else {
          // An empty repository: the git data API needs one commit first (a README, replaced below in "replace" mode)
          await call("PUT", `${r(ref)}/contents/README.md`, { body: { message: "Start the repository", content: b64(new TextEncoder().encode(`# ${ref.repo}\n`)), branch } });
          parent = await api.branchHead(ref, branch);
          if (!parent) throw new GitHubError("Couldn't start the empty repository. Try again.", 500);
        }
      }
      const before = await api.tree(ref, parent);
      if (before.truncated && input.mode === "replace") throw new GitHubError("This repository is too big to replace in one go. Use merge mode to change only some files.", 400);
      const existing = new Map(before.files.map((f) => [f.path, f]));
      const wanted = new Map(input.files.map((f) => [f.path, f]));
      const removeSet = new Set((input.remove ?? []).map((p) => cleanRepoPath(p)).filter((p): p is string => !!p));

      const changes: { path: string; sha: string | null; bytes?: Uint8Array }[] = [];
      const added: string[] = [];
      const changed: string[] = [];
      const removed: string[] = [];
      for (const f of input.files) {
        const sha = gitBlobSha(f.bytes);
        const old = existing.get(f.path);
        if (old?.sha === sha) continue;
        (old ? changed : added).push(f.path);
        changes.push({ path: f.path, sha, bytes: f.bytes });
      }
      for (const old of before.files) {
        const goes = input.mode === "replace" ? !wanted.has(old.path) : removeSet.has(old.path);
        if (goes) {
          removed.push(old.path);
          changes.push({ path: old.path, sha: null });
        }
      }
      if (!changes.length) return { commit: null, previous: parent, added, changed, removed, branch };

      // Upload the new contents (a few at a time)
      const uploads = changes.filter((c) => c.bytes);
      let next = 0;
      const worker = async () => {
        while (next < uploads.length) {
          const c = uploads[next++];
          const blob = await call<{ sha: string }>("POST", `${r(ref)}/git/blobs`, { body: { content: b64(c.bytes!), encoding: "base64" } });
          c.sha = blob.sha;
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, uploads.length) }, worker));

      const tree = await call<{ sha: string }>("POST", `${r(ref)}/git/trees`, {
        body: {
          base_tree: before.sha,
          tree: changes.map((c) => ({ path: c.path, mode: existing.get(c.path)?.mode === "100755" ? "100755" : "100644", type: "blob", sha: c.sha })),
        },
      });
      const commit = await call<{ sha: string; html_url?: string }>("POST", `${r(ref)}/git/commits`, { body: { message: input.message.slice(0, 2000) || "Update from Baba", tree: tree.sha, parents: [parent] } });
      // Not forced: if someone pushed meanwhile, this fails instead of losing their work
      await call("PATCH", `${r(ref)}/git/refs/heads/${pathPart(branch)}`, { body: { sha: commit.sha, force: false } });
      return { commit: commit.sha, previous: parent, added, changed, removed, branch };
    },

    /** A new commit on `branch` whose files are exactly those of `commitSha` (an undo that keeps history). */
    async restoreCommit(ref: RepoRef, input: { branch: string; commitSha: string; message?: string }) {
      const branch = cleanBranch(input.branch);
      const head = await api.branchHead(ref, branch);
      if (!head) throw new GitHubError(`There's no branch "${branch}".`, 404);
      const treeSha = await api.commitTree(ref, input.commitSha);
      if (treeSha === (await api.commitTree(ref, head))) return { commit: null, previous: head, branch };
      const commit = await call<{ sha: string }>("POST", `${r(ref)}/git/commits`, { body: { message: input.message || `Put the files back as they were in ${input.commitSha.slice(0, 7)}`, tree: treeSha, parents: [head] } });
      await call("PATCH", `${r(ref)}/git/refs/heads/${pathPart(branch)}`, { body: { sha: commit.sha, force: false } });
      return { commit: commit.sha, previous: head, branch };
    },

    async commits(ref: RepoRef, opts: { branch?: string; path?: string; limit?: number } = {}) {
      const data = await call<{ sha: string; html_url: string; commit: { message: string; author?: { name?: string; date?: string } } }[]>("GET", `${r(ref)}/commits`, {
        query: { sha: opts.branch, path: opts.path, per_page: Math.min(100, opts.limit ?? 20) },
      });
      return data.map((c) => ({ sha: c.sha, message: c.commit.message, author: c.commit.author?.name ?? "", date: c.commit.author?.date ?? "", url: c.html_url }));
    },

    async compare(ref: RepoRef, baseRef: string, headRef: string) {
      const data = await call<{ status: string; ahead_by: number; behind_by: number; commits: { sha: string; commit: { message: string } }[]; files?: { filename: string; status: string; additions: number; deletions: number }[] }>(
        "GET",
        `${r(ref)}/compare/${encodeURIComponent(baseRef)}...${encodeURIComponent(headRef)}`,
      );
      return { status: data.status, ahead: data.ahead_by, behind: data.behind_by, commits: data.commits.map((c) => ({ sha: c.sha, message: c.commit.message })), files: (data.files ?? []).map((f) => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions })) };
    },

    async issues(ref: RepoRef, state: "open" | "closed" | "all" = "open", limit = 30) {
      const data = await call<{ number: number; title: string; state: string; user?: { login?: string }; labels?: ({ name?: string } | string)[]; comments: number; html_url: string; updated_at: string; pull_request?: unknown }[]>("GET", `${r(ref)}/issues`, {
        query: { state, per_page: Math.min(100, limit) },
      });
      // The issues list includes pull requests: those are listed separately
      return data
        .filter((i) => !i.pull_request)
        .map((i) => ({ number: i.number, title: i.title, state: i.state, author: i.user?.login ?? "", labels: (i.labels ?? []).map((l) => (typeof l === "string" ? l : l.name ?? "")).filter(Boolean), comments: i.comments, url: i.html_url, updatedAt: i.updated_at }));
    },

    async issue(ref: RepoRef, number: number) {
      const [i, comments] = await Promise.all([
        call<{ number: number; title: string; state: string; body?: string | null; user?: { login?: string }; html_url: string; pull_request?: unknown }>("GET", `${r(ref)}/issues/${number}`),
        call<{ user?: { login?: string }; body?: string; created_at: string }[]>("GET", `${r(ref)}/issues/${number}/comments`, { query: { per_page: 50 } }),
      ]);
      return { number: i.number, title: i.title, state: i.state, body: i.body ?? "", author: i.user?.login ?? "", url: i.html_url, isPull: Boolean(i.pull_request), comments: comments.map((c) => ({ author: c.user?.login ?? "", body: c.body ?? "", at: c.created_at })) };
    },

    async createIssue(ref: RepoRef, input: { title: string; body?: string; labels?: string[] }) {
      const data = await call<{ number: number; html_url: string }>("POST", `${r(ref)}/issues`, { body: { title: input.title.slice(0, 256), body: input.body?.slice(0, 60000), labels: input.labels?.length ? input.labels : undefined } });
      return { number: data.number, url: data.html_url };
    },

    async comment(ref: RepoRef, number: number, body: string) {
      const data = await call<{ html_url: string }>("POST", `${r(ref)}/issues/${number}/comments`, { body: { body: body.slice(0, 60000) } });
      return data.html_url;
    },

    async setIssueState(ref: RepoRef, number: number, state: "open" | "closed") {
      await call("PATCH", `${r(ref)}/issues/${number}`, { body: { state } });
    },

    async pulls(ref: RepoRef, state: "open" | "closed" | "all" = "open", limit = 30) {
      const data = await call<{ number: number; title: string; state: string; user?: { login?: string }; head: { ref: string }; base: { ref: string }; draft?: boolean; merged_at?: string | null; html_url: string; updated_at: string }[]>("GET", `${r(ref)}/pulls`, {
        query: { state, per_page: Math.min(100, limit) },
      });
      return data.map((p) => ({ number: p.number, title: p.title, state: p.merged_at ? "merged" : p.state, author: p.user?.login ?? "", head: p.head.ref, base: p.base.ref, draft: p.draft === true, url: p.html_url, updatedAt: p.updated_at }));
    },

    async pull(ref: RepoRef, number: number) {
      const [p, files] = await Promise.all([
        call<{ number: number; title: string; state: string; body?: string | null; user?: { login?: string }; head: { ref: string; sha: string }; base: { ref: string }; merged?: boolean; mergeable?: boolean | null; html_url: string; additions?: number; deletions?: number }>("GET", `${r(ref)}/pulls/${number}`),
        call<{ filename: string; status: string; additions: number; deletions: number; patch?: string }[]>("GET", `${r(ref)}/pulls/${number}/files`, { query: { per_page: 100 } }),
      ]);
      return {
        number: p.number,
        title: p.title,
        state: p.merged ? "merged" : p.state,
        body: p.body ?? "",
        author: p.user?.login ?? "",
        head: p.head.ref,
        headSha: p.head.sha,
        base: p.base.ref,
        mergeable: p.mergeable ?? null,
        url: p.html_url,
        files: files.map((f) => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch ?? "" })),
      };
    },

    async createPull(ref: RepoRef, input: { title: string; head: string; base: string; body?: string; draft?: boolean }) {
      const data = await call<{ number: number; html_url: string }>("POST", `${r(ref)}/pulls`, { body: { title: input.title.slice(0, 256), head: input.head, base: input.base, body: input.body?.slice(0, 60000), draft: input.draft === true } });
      return { number: data.number, url: data.html_url };
    },

    async mergePull(ref: RepoRef, number: number, method: "merge" | "squash" | "rebase" = "merge") {
      const data = await call<{ sha: string; merged: boolean; message?: string }>("PUT", `${r(ref)}/pulls/${number}/merge`, { body: { merge_method: method } });
      return { sha: data.sha, merged: data.merged };
    },

    async setPullState(ref: RepoRef, number: number, state: "open" | "closed") {
      await call("PATCH", `${r(ref)}/pulls/${number}`, { body: { state } });
    },

    async releases(ref: RepoRef, limit = 10) {
      const data = await call<{ id: number; tag_name: string; name?: string | null; draft: boolean; prerelease: boolean; published_at?: string | null; html_url: string }[]>("GET", `${r(ref)}/releases`, { query: { per_page: limit } });
      return data.map((x) => ({ id: x.id, tag: x.tag_name, name: x.name ?? "", draft: x.draft, prerelease: x.prerelease, publishedAt: x.published_at ?? null, url: x.html_url }));
    },

    async createRelease(ref: RepoRef, input: { tag: string; name?: string; body?: string; target?: string; draft: boolean }) {
      const data = await call<{ id: number; html_url: string }>("POST", `${r(ref)}/releases`, { body: { tag_name: input.tag, name: input.name, body: input.body?.slice(0, 120000), target_commitish: input.target, draft: input.draft } });
      return { id: data.id, url: data.html_url };
    },

    /** The code at a branch, tag or commit, as a zip. */
    async zipball(ref: RepoRef, at: string) {
      const response = await raw("GET", `${r(ref)}/zipball/${pathPart(at)}`);
      if (!response.ok) throw new GitHubError(friendly(response.status, "", []), response.status);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > 150 * 1024 * 1024) throw new GitHubError("The repository is larger than 150 MB as a zip.", 400);
      return bytes;
    },
  };
  return api;
}

export type GitHubApi = ReturnType<typeof createGitHubApi>;
