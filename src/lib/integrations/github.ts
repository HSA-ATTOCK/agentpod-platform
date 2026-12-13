import "server-only";
import { fileAimingAtBaba, inputNamesBabaHost, OWN_SITE_REFUSAL } from "@/lib/app-host";
import { findSessionFile, getClaude } from "@/lib/baba/server";
import { canManage, type AppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { rateLimitedShared } from "@/lib/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { DeployProgress } from "@/types/chat";
import type { Json } from "@/types/database";
import { decrypt, encrypt } from "./crypto";
import {
  checkPushFiles,
  cleanBranch,
  cleanRepoPath,
  codeKind,
  createGitHubApi,
  GitHubError,
  looksText,
  parseRepo,
  readCodeZip,
  type GitHubApi,
  type PushFile,
  type RepoRef,
} from "./github-api";
import { credentialSource, withConnectionUse } from "./sharing";
import { GITHUB_NEEDS_APPROVAL, missingScopes, previousCommitNote } from "./github-tools";
export * from "./github-tools";
import { apiFor as vercelApiFor, babaSiteFiles, recordDeploy, vercelConnection } from "./vercel";
import { projectName, runDeployment, VercelError, withStaticConfig, type DeployFile } from "./vercel-api";

/**
 * GitHub connection: the workspace pastes a GitHub personal access token (fine-grained, or classic
 * with the "repo" scope) into Baba's secure box, never the chat. It's encrypted in
 * integration_credentials and only used by this server, for api.github.com.
 * Baba can then read the workspace's repositories (files, commits, issues, pull requests), and, with
 * a person's approval: make repositories, put code on them (a Baba website, an app's source zip, or
 * files it wrote) as one commit, open and answer issues and pull requests, make branches and releases,
 * and put a repository's website live on Vercel (connected to the repository, so every push deploys).
 * A push can be undone: Baba puts the files back as they were (a new commit, history kept).
 */

export const GITHUB_PROVIDER = "github";

export type GitHubConfig = { login: string; name: string | null; scopes: string[] | null; orgs: string[]; connectedAt: string };

const apiBase = () => process.env.GITHUB_API_URL || undefined;
const apiFor = (token: string): GitHubApi => createGitHubApi(token, { baseUrl: apiBase() });

export async function githubConnection(workspaceId: string) {
  const db = getSupabaseAdmin();
  const { data: row } = await db
    .from("integrations")
    .select("id, config, created_at")
    .eq("workspace_id", workspaceId)
    .eq("provider", GITHUB_PROVIDER)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row) return null;
  const source = await credentialSource(row.id, workspaceId);
  const { data: cred } = await db.from("integration_credentials").select("secret_enc").eq("integration_id", source.id).maybeSingle();
  if (!cred) return null;
  return { id: row.id, config: row.config as unknown as GitHubConfig, token: decrypt(cred.secret_enc) };
}

/** What the Integrations page shows (never the token). */
export async function githubSummary(workspaceId: string) {
  const conn = await withConnectionUse("read", () => githubConnection(workspaceId)).catch(() => null);
  return conn ? { login: conn.config.login ?? "", orgs: conn.config.orgs ?? [], connectedAt: conn.config.connectedAt ?? null } : null;
}

export async function connectGitHub(ctx: AppContext, rawToken: string) {
  const token = rawToken.trim().replace(/^(Bearer|token)\s+/i, "");
  if (token.length < 20 || token.length > 300 || /\s/.test(token)) throw new Error("That doesn't look like a GitHub token. Copy the whole token from github.com → Settings → Developer settings → Personal access tokens.");
  // Checks the token (a wrong one is refused here, before anything is saved)
  const api = apiFor(token);
  const user = await api.user();
  const scopeProblem = missingScopes(user.scopes);
  if (scopeProblem) throw new Error(scopeProblem);
  const orgs = await api.orgs().catch(() => [] as string[]);
  const config: GitHubConfig = { login: user.login, name: user.name, scopes: user.scopes, orgs: orgs.slice(0, 50), connectedAt: new Date().toISOString() };
  const db = getSupabaseAdmin();
  await db.from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", GITHUB_PROVIDER);
  const { data: row, error } = await db
    .from("integrations")
    .insert({ workspace_id: ctx.workspace.id, provider: GITHUB_PROVIDER, label: "GitHub", status: "connected", connected_by: ctx.user.id, config: config as unknown as Json })
    .select("id")
    .single();
  if (error || !row) {
    if (/quota|limit/i.test(error?.message ?? "")) throw new Error("Your plan's limit on connected tools is reached. Remove one on the Integrations page, or upgrade.");
    throw new Error(`Couldn't save the GitHub connection: ${error?.message ?? "unknown error"}`);
  }
  const { error: credError } = await db
    .from("integration_credentials")
    .upsert({ integration_id: row.id, workspace_id: ctx.workspace.id, secret_enc: encrypt(token), updated_at: new Date().toISOString() });
  if (credError) {
    await db.from("integrations").delete().eq("id", row.id);
    throw new Error(`Couldn't save the GitHub token: ${credError.message}`);
  }
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.github_connected", targetType: "integration", targetId: row.id, details: { login: user.login, orgs: orgs.length } });
  return { login: user.login, orgs };
}

export async function disconnectGitHub(ctx: AppContext) {
  await getSupabaseAdmin().from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", GITHUB_PROVIDER);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.github_disconnected" });
}

// ---- Tools Baba calls ----

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const num = (input: Input, key: string) => (typeof input[key] === "number" ? (input[key] as number) : typeof input[key] === "string" && /^\d+$/.test((input[key] as string).trim()) ? Number(input[key]) : NaN);

const NOT_CONNECTED =
  "GitHub isn't connected to this workspace yet. Call github_connect: it shows a secure box in the chat for a GitHub token (made at github.com/settings/tokens). Then try again.";

type Scope = { ctx: AppContext; sessionId: string; conversationId: string; onProgress?: (progress: DeployProgress) => void };
type Conn = NonNullable<Awaited<ReturnType<typeof githubConnection>>>;

export async function runGitHubTool(name: string, input: Input, scope: Scope): Promise<Result> {
  const { ctx } = scope;
  const conn = await githubConnection(ctx.workspace.id);
  if (!conn) return { text: NOT_CONNECTED, isError: true };
  if (GITHUB_NEEDS_APPROVAL.has(name)) {
    if (ctx.workspace.role === "viewer") return { text: "Viewers can read GitHub but not change it. Ask a workspace member.", isError: true };
    const membersMay = (name === "github_issue" || name === "github_pull_request") && ["create", "comment", ""].includes(str(input, "action"));
    if (!membersMay && !canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can change code on GitHub (members can open and comment on issues and pull requests).", isError: true };
    // Baba's own address never goes onto a customer's project
    if (inputNamesBabaHost(input)) return { text: OWN_SITE_REFUSAL, isError: true };
  }
  const api = apiFor(conn.token);
  try {
    switch (name) {
      case "github_status":
        return { text: await statusText(api, conn), isError: false };
      case "github_repos":
        return await listRepos(api, input);
      case "github_files":
        return await readFiles(api, conn, input);
      case "github_activity":
        return await activity(api, conn, input);
      case "github_create_repo":
        return await createRepo(api, conn, ctx, input);
      case "github_push":
        return await push(api, conn, input, scope);
      case "github_restore_commit":
        return await restore(api, conn, ctx, input);
      case "github_branch":
        return await branch(api, conn, ctx, input);
      case "github_issue":
        return await issue(api, conn, ctx, input);
      case "github_pull_request":
        return await pullRequest(api, conn, ctx, input);
      case "github_release":
        return await release(api, conn, ctx, input);
      case "vercel_from_github":
        return await vercelFromGitHub(api, conn, input, scope);
      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  } catch (error) {
    if (error instanceof GitHubError || error instanceof VercelError) return { text: error.message, isError: true };
    return { text: error instanceof Error ? error.message : "Something went wrong talking to GitHub.", isError: true };
  }
}

const ref = (conn: Conn, input: Input) => parseRepo(str(input, "repo"), conn.config.login);
const full = (r: RepoRef) => `${r.owner}/${r.repo}`;
const short = (sha: string) => sha.slice(0, 7);
const oneLine = (s: string) => s.split("\n")[0].slice(0, 120);

async function statusText(api: GitHubApi, conn: Conn) {
  const repos = await api.repos(10);
  const scopeNote = missingScopes(conn.config.scopes);
  return [
    `Connected to GitHub as ${conn.config.login}${conn.config.name ? ` (${conn.config.name})` : ""}.`,
    conn.config.orgs?.length ? `Organisations: ${conn.config.orgs.join(", ")}.` : "",
    conn.config.scopes === null ? "Fine-grained token: it reaches only the repositories and permissions chosen when it was made." : "",
    scopeNote ?? "",
    repos.length ? `Recently changed repositories:\n${repos.map(repoLine).join("\n")}` : "The token can't see any repositories yet.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const repoLine = (r: Awaited<ReturnType<GitHubApi["repos"]>>[number]) =>
  `- ${r.fullName} (${r.private ? "private" : "public"}${r.archived ? ", archived" : ""}${r.canPush ? "" : ", read only"}), default branch ${r.defaultBranch}${r.pushedAt ? `, changed ${r.pushedAt.slice(0, 10)}` : ""}${r.description ? `: ${r.description.slice(0, 100)}` : ""}`;

async function listRepos(api: GitHubApi, input: Input): Promise<Result> {
  const limit = Math.min(100, Math.max(1, Number.isFinite(num(input, "limit")) ? num(input, "limit") : 30));
  const repos = await api.repos(limit);
  const filter = str(input, "search").toLowerCase();
  const shown = filter ? repos.filter((r) => r.fullName.toLowerCase().includes(filter) || (r.description ?? "").toLowerCase().includes(filter)) : repos;
  return { text: shown.length ? `Repositories (${shown.length}):\n${shown.map(repoLine).join("\n")}` : filter ? `No repository matches "${filter}" among the ${repos.length} most recently changed.` : "The token can't see any repositories.", isError: false };
}

const MAX_TEXT = 30_000;

async function readFiles(api: GitHubApi, conn: Conn, input: Input): Promise<Result> {
  const r = ref(conn, input);
  const info = await api.repo(r);
  const at = str(input, "ref") || info.defaultBranch;
  const rawPath = str(input, "path").replace(/^\/+|\/+$/g, "");
  if (!rawPath) {
    // The whole repository's file list
    const head = await api.branchHead(r, at);
    let tree: Awaited<ReturnType<GitHubApi["tree"]>>;
    try {
      tree = await api.tree(r, head ?? at);
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 409 || error.status === 404) && !head) return { text: `${full(r)} has no files yet (or there's no branch, tag or commit "${at}").`, isError: false };
      throw error;
    }
    const list = tree.files.slice(0, 400).map((f) => `${f.path} (${f.size} bytes)`);
    return {
      text: `${full(r)} at ${at} (${info.private ? "private" : "public"}, default branch ${info.defaultBranch}): ${tree.files.length} files${tree.truncated ? " (GitHub cut the list short)" : ""}.\n${list.join("\n")}${tree.files.length > 400 ? `\n…and ${tree.files.length - 400} more. Read a folder with path.` : ""}`,
      isError: false,
    };
  }
  const path = cleanRepoPath(rawPath);
  if (!path) return { text: `"${rawPath}" isn't a valid path in a repository.`, isError: true };
  const found = await api.contents(r, path, at);
  if (found.kind === "dir") return { text: `${full(r)}/${path} at ${at}:\n${found.entries.map((e) => `${e.type === "dir" ? "📁 " : ""}${e.path}${e.type === "file" ? ` (${e.size} bytes)` : ""}`).join("\n") || "(empty)"}`, isError: false };
  if (!looksText(found.bytes)) return { text: `${full(r)}/${found.path} at ${at} is a ${found.size}-byte binary file (a picture or similar), so it isn't shown as text.`, isError: false };
  const text = new TextDecoder().decode(found.bytes);
  return { text: `${full(r)}/${found.path} at ${at} (${found.size} bytes):\n\n${text.slice(0, MAX_TEXT)}${text.length > MAX_TEXT ? `\n\n…cut here (${text.length - MAX_TEXT} more characters).` : ""}`, isError: false };
}

async function activity(api: GitHubApi, conn: Conn, input: Input): Promise<Result> {
  const r = ref(conn, input);
  const kind = str(input, "kind") || "commits";
  const state = (["open", "closed", "all"].includes(str(input, "state")) ? str(input, "state") : "open") as "open" | "closed" | "all";
  const number = num(input, "number");
  switch (kind) {
    case "commits": {
      const commits = await api.commits(r, { branch: str(input, "branch") || str(input, "ref") || undefined, path: str(input, "path") || undefined, limit: 20 });
      return { text: commits.length ? `Latest commits on ${full(r)}:\n${commits.map((c) => `- ${short(c.sha)} ${c.date.slice(0, 10)} ${c.author}: ${oneLine(c.message)}`).join("\n")}` : "No commits.", isError: false };
    }
    case "branches": {
      const branches = await api.branches(r);
      return { text: `Branches of ${full(r)}:\n${branches.map((b) => `- ${b.name} at ${short(b.sha)}${b.protected ? " (protected)" : ""}`).join("\n") || "none"}`, isError: false };
    }
    case "issues": {
      if (Number.isInteger(number)) {
        const i = await api.issue(r, number);
        return {
          text: `${i.isPull ? "Pull request" : "Issue"} #${i.number} on ${full(r)} (${i.state}) by ${i.author}: ${i.title}\n${i.url}\n\n${i.body.slice(0, 8000)}${i.comments.length ? `\n\nComments:\n${i.comments.map((c) => `- ${c.author} (${c.at.slice(0, 10)}): ${c.body.slice(0, 1500)}`).join("\n")}` : ""}`,
          isError: false,
        };
      }
      const issues = await api.issues(r, state);
      return { text: issues.length ? `${state === "all" ? "" : `${state[0].toUpperCase()}${state.slice(1)} `}issues on ${full(r)}:\n${issues.map((i) => `- #${i.number} ${i.title} (${i.author}${i.labels.length ? `; ${i.labels.join(", ")}` : ""}; ${i.comments} comments)`).join("\n")}` : `No ${state === "all" ? "" : `${state} `}issues.`, isError: false };
    }
    case "pulls": {
      if (Number.isInteger(number)) {
        const p = await api.pull(r, number);
        const files = p.files.map((f) => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions})${f.patch ? `\n${f.patch.slice(0, 3000)}` : ""}`).join("\n");
        return {
          text: `Pull request #${p.number} on ${full(r)} (${p.state}${p.mergeable === false ? ", has conflicts" : ""}) by ${p.author}: ${p.title}\n${p.head} → ${p.base}\n${p.url}\n\n${p.body.slice(0, 6000)}\n\nChanged files:\n${files.slice(0, MAX_TEXT)}`,
          isError: false,
        };
      }
      const pulls = await api.pulls(r, state);
      return { text: pulls.length ? `Pull requests on ${full(r)}:\n${pulls.map((p) => `- #${p.number} ${p.title} (${p.state}${p.draft ? ", draft" : ""}; ${p.head} → ${p.base}; ${p.author})`).join("\n")}` : `No ${state === "all" ? "" : `${state} `}pull requests.`, isError: false };
    }
    case "releases": {
      const releases = await api.releases(r);
      return { text: releases.length ? `Releases of ${full(r)}:\n${releases.map((x) => `- ${x.tag}${x.name ? ` "${x.name}"` : ""}${x.draft ? " (draft)" : ""}${x.prerelease ? " (pre-release)" : ""}${x.publishedAt ? `, ${x.publishedAt.slice(0, 10)}` : ""}`).join("\n")}` : "No releases.", isError: false };
    }
    case "compare": {
      const base = str(input, "base");
      const head = str(input, "head");
      if (!base || !head) return { text: "Give base and head (branches, tags or commits) to compare.", isError: true };
      const c = await api.compare(r, base, head);
      return {
        text: `${head} is ${c.ahead} commit${c.ahead === 1 ? "" : "s"} ahead of and ${c.behind} behind ${base} on ${full(r)}.\n${c.commits.map((x) => `- ${short(x.sha)} ${oneLine(x.message)}`).join("\n")}${c.files.length ? `\n\nFiles:\n${c.files.slice(0, 200).map((f) => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions})`).join("\n")}` : ""}`,
        isError: false,
      };
    }
    default:
      return { text: "kind must be commits, branches, issues, pulls, releases or compare.", isError: true };
  }
}

async function logChange(ctx: AppContext, action: string, repo: RepoRef, details: Record<string, unknown>) {
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: `integration.github_${action}`, targetType: "github_repo", targetId: full(repo), details });
}

async function createRepo(api: GitHubApi, conn: Conn, ctx: AppContext, input: Input): Promise<Result> {
  const org = str(input, "org") && str(input, "org").toLowerCase() !== conn.config.login.toLowerCase() ? str(input, "org") : null;
  const owner = org ?? conn.config.login;
  const name = str(input, "name");
  if (!name) return { text: "Give the new repository a name.", isError: true };
  const existing = await api.findRepo({ owner, repo: name });
  if (existing) return { text: `${existing.fullName} already exists (${existing.url}). Put code on it with github_push, or choose another name.`, isError: true };
  const repo = await api.createRepo({ name, description: str(input, "description"), private: input.private !== false, org });
  await logChange(ctx, "repo_created", { owner: repo.owner, repo: repo.name }, { private: repo.private });
  return { text: `Made ${repo.private ? "the private" : "the PUBLIC"} repository ${repo.fullName}: ${repo.url} (default branch ${repo.defaultBranch}, with a first README commit). Put code on it with github_push.`, isError: false };
}

/** The newest file with this name in the conversation's outputs. */
async function sessionZip(sessionId: string, rawName: string) {
  const zipName = rawName.split("/").pop() ?? "";
  if (!zipName.toLowerCase().endsWith(".zip")) throw new GitHubError("zip_file_name must be a .zip in /mnt/session/outputs/ (e.g. acme-app-source.zip).", 400);
  const { file, files } = await findSessionFile(sessionId, zipName);
  if (!file) throw new GitHubError(`No file called "${zipName}" in this conversation's outputs. Zips there: ${[...new Set(files.filter((f) => f.filename.endsWith(".zip")).map((f) => f.filename))].join(", ") || "none"}.`, 400);
  if (file.expires_at && Date.parse(file.expires_at) <= Date.now()) throw new GitHubError(`"${zipName}" has expired (Baba keeps the files it makes for 30 days). Ask Baba to make it again.`, 400);
  const download = await getClaude().beta.files.download(file.id);
  return { zipName, bytes: new Uint8Array(await download.arrayBuffer()) };
}

/** Inline files Baba wrote: [{path, content}] (text). */
function inlineFiles(input: Input): PushFile[] | string {
  if (!Array.isArray(input.files)) return "files must be a list of {path, content}.";
  const out: PushFile[] = [];
  for (const f of input.files) {
    if (!f || typeof f !== "object" || typeof (f as Input).path !== "string" || typeof (f as Input).content !== "string") return "Each file needs a path and a content (text).";
    out.push({ path: (f as Input).path as string, bytes: new TextEncoder().encode((f as Input).content as string) });
  }
  return out;
}

async function push(api: GitHubApi, conn: Conn, input: Input, scope: Scope): Promise<Result> {
  const { ctx } = scope;
  const wait = await rateLimitedShared(`github-push:${ctx.workspace.id}`, 60, 60 * 60_000);
  if (wait) return { text: `Too many GitHub pushes this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, isError: true };
  const r = ref(conn, input);
  const info = await api.repo(r);
  if (info.archived) return { text: `${info.fullName} is archived (read only). Unarchive it on GitHub first.`, isError: true };
  if (!info.canPush) return { text: `The GitHub token can read ${info.fullName} but not change it. Give it write access (Contents: Read and write), then reconnect.`, isError: true };
  const branchName = cleanBranch(str(input, "branch") || info.defaultBranch);
  const message = str(input, "message") || "Update from Baba";

  let files: PushFile[];
  let sourceNote = "";
  const siteId = str(input, "site_id");
  const zip = str(input, "zip_file_name");
  if (siteId) {
    const version = Number.isInteger(num(input, "site_version")) ? num(input, "site_version") : undefined;
    // Placeholders are filled for where the website will be shown (forms keep sending to Baba)
    const siteUrl = str(input, "site_url") || `https://${projectName(r.repo)}.vercel.app`;
    const built = await babaSiteFiles(ctx, siteId, siteUrl, version);
    files = withStaticConfig(built.files);
    sourceNote = `Website "${built.site.name}" version ${built.version}, built for ${siteUrl} (its forms send messages to Baba).`;
  } else if (zip) {
    const downloaded = await sessionZip(scope.sessionId, zip);
    const read = readCodeZip(downloaded.bytes);
    files = read.files;
    sourceNote = `From ${downloaded.zipName}.${read.skipped.length ? ` Left out ${read.skipped.join(", ")} (secret files never go to GitHub).` : ""}`;
  } else {
    const inline = inlineFiles(input);
    if (typeof inline === "string") return { text: `Give site_id (a Baba website), zip_file_name (a zip in /mnt/session/outputs/) or files. ${inline}`, isError: true };
    files = inline;
  }
  const checked = checkPushFiles(files);
  const mode = str(input, "mode") === "merge" || str(input, "mode") === "replace" ? (str(input, "mode") as "merge" | "replace") : siteId || zip ? "replace" : "merge";
  const remove = Array.isArray(input.remove) ? input.remove.filter((p): p is string => typeof p === "string") : [];
  scope.onProgress?.({ phase: "uploading", project: full(r), production: true, startedAt: Date.now(), updatedAt: Date.now(), files: checked.files.length, lines: [] });
  const result = await api.pushFiles(r, { branch: branchName, message, files: checked.files, mode, remove });
  const skipped = checked.skipped.length ? `\nLeft out ${checked.skipped.length} file${checked.skipped.length === 1 ? "" : "s"} that never go to GitHub (dependencies, build output, .env): ${checked.skipped.slice(0, 8).join(", ")}${checked.skipped.length > 8 ? "…" : ""}.` : "";
  if (!result.commit) return { text: `Nothing changed: ${full(r)} branch ${result.branch} already has exactly these files.${skipped}`, isError: false };
  await logChange(ctx, "pushed", r, { branch: result.branch, commit: result.commit, previous: result.previous, mode, added: result.added.length, changed: result.changed.length, removed: result.removed.length });
  const list = (label: string, paths: string[]) => (paths.length ? `\n${label} (${paths.length}): ${paths.slice(0, 15).join(", ")}${paths.length > 15 ? "…" : ""}` : "");
  return {
    text: `Pushed to ${full(r)} branch ${result.branch} as commit ${short(result.commit)}: https://github.com/${full(r)}/commit/${result.commit}${sourceNote ? `\n${sourceNote}` : ""}${list("Added", result.added)}${list("Changed", result.changed)}${list("Removed", result.removed)}${skipped}\n${previousCommitNote(result.previous, result.branch)}`,
    isError: false,
  };
}

async function restore(api: GitHubApi, conn: Conn, ctx: AppContext, input: Input): Promise<Result> {
  const r = ref(conn, input);
  const sha = str(input, "commit_sha");
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) return { text: "Give commit_sha (the commit whose files to put back).", isError: true };
  const branchName = cleanBranch(str(input, "branch") || (await api.repo(r)).defaultBranch);
  const result = await api.restoreCommit(r, { branch: branchName, commitSha: sha });
  if (!result.commit) return { text: `Nothing to put back: ${full(r)} branch ${branchName} already has the files of ${short(sha)}.`, isError: false };
  await logChange(ctx, "restored", r, { branch: branchName, to: sha, commit: result.commit, previous: result.previous });
  return { text: `${full(r)} branch ${branchName} has the files of ${short(sha)} again (new commit ${short(result.commit)}; history kept). ${previousCommitNote(result.previous, branchName)}`, isError: false };
}

async function branch(api: GitHubApi, conn: Conn, ctx: AppContext, input: Input): Promise<Result> {
  const r = ref(conn, input);
  const name = cleanBranch(str(input, "name"));
  const info = await api.repo(r);
  const from = str(input, "from") || info.defaultBranch;
  if (await api.branchHead(r, name)) return { text: `${full(r)} already has a branch "${name}".`, isError: true };
  const sha = /^[0-9a-f]{40}$/i.test(from) ? from : await api.branchHead(r, from);
  if (!sha) return { text: `There's no branch "${from}" on ${full(r)} to start from.`, isError: true };
  await api.createBranch(r, name, sha);
  await logChange(ctx, "branch_created", r, { branch: name, from });
  return { text: `Made the branch "${name}" on ${full(r)} from ${from} (${short(sha)}).`, isError: false };
}

async function issue(api: GitHubApi, conn: Conn, ctx: AppContext, input: Input): Promise<Result> {
  const r = ref(conn, input);
  const action = str(input, "action") || "create";
  const number = num(input, "number");
  if (action === "create") {
    if (!str(input, "title")) return { text: "Give the issue a title.", isError: true };
    const labels = Array.isArray(input.labels) ? input.labels.filter((l): l is string => typeof l === "string").slice(0, 10) : [];
    const made = await api.createIssue(r, { title: str(input, "title"), body: str(input, "body"), labels });
    await logChange(ctx, "issue_created", r, { number: made.number });
    return { text: `Opened issue #${made.number} on ${full(r)}: ${made.url}`, isError: false };
  }
  if (!Number.isInteger(number)) return { text: "Give the issue number.", isError: true };
  if (action === "comment") {
    if (!str(input, "body")) return { text: "Give the comment (body).", isError: true };
    const url = await api.comment(r, number, str(input, "body"));
    await logChange(ctx, "commented", r, { number });
    return { text: `Commented on ${full(r)} #${number}: ${url}`, isError: false };
  }
  if (action === "close" || action === "reopen") {
    await api.setIssueState(r, number, action === "close" ? "closed" : "open");
    await logChange(ctx, action === "close" ? "issue_closed" : "issue_reopened", r, { number });
    return { text: `${action === "close" ? "Closed" : "Reopened"} issue #${number} on ${full(r)}.`, isError: false };
  }
  return { text: "action must be create, comment, close or reopen.", isError: true };
}

async function pullRequest(api: GitHubApi, conn: Conn, ctx: AppContext, input: Input): Promise<Result> {
  const r = ref(conn, input);
  const action = str(input, "action") || "create";
  const number = num(input, "number");
  if (action === "create") {
    const head = str(input, "head");
    if (!head || !str(input, "title")) return { text: "Give head (the branch with the changes) and a title.", isError: true };
    const base = str(input, "base") || (await api.repo(r)).defaultBranch;
    const made = await api.createPull(r, { title: str(input, "title"), head, base, body: str(input, "body"), draft: input.draft === true });
    await logChange(ctx, "pull_created", r, { number: made.number, head, base });
    return { text: `Opened pull request #${made.number} on ${full(r)} (${head} → ${base}): ${made.url}`, isError: false };
  }
  if (!Number.isInteger(number)) return { text: "Give the pull request number.", isError: true };
  if (action === "comment") {
    if (!str(input, "body")) return { text: "Give the comment (body).", isError: true };
    const url = await api.comment(r, number, str(input, "body"));
    await logChange(ctx, "commented", r, { number });
    return { text: `Commented on pull request #${number} on ${full(r)}: ${url}`, isError: false };
  }
  if (action === "merge") {
    const method = (["merge", "squash", "rebase"].includes(str(input, "merge_method")) ? str(input, "merge_method") : "merge") as "merge" | "squash" | "rebase";
    const before = await api.pull(r, number);
    if (before.state !== "open") return { text: `Pull request #${number} is ${before.state}, so it can't be merged.`, isError: true };
    if (before.mergeable === false) return { text: `Pull request #${number} has conflicts with ${before.base}. They have to be fixed first.`, isError: true };
    const baseBefore = await api.branchHead(r, before.base);
    const merged = await api.mergePull(r, number, method);
    if (!merged.merged) return { text: `GitHub didn't merge pull request #${number}.`, isError: true };
    await logChange(ctx, "pull_merged", r, { number, method, commit: merged.sha, previous: baseBefore });
    return { text: `Merged pull request #${number} into ${before.base} on ${full(r)} (commit ${short(merged.sha)}).${baseBefore ? ` ${previousCommitNote(baseBefore, before.base)}` : ""}`, isError: false };
  }
  if (action === "close" || action === "reopen") {
    await api.setPullState(r, number, action === "close" ? "closed" : "open");
    await logChange(ctx, action === "close" ? "pull_closed" : "pull_reopened", r, { number });
    return { text: `${action === "close" ? "Closed" : "Reopened"} pull request #${number} on ${full(r)}.`, isError: false };
  }
  return { text: "action must be create, comment, merge, close or reopen.", isError: true };
}

async function release(api: GitHubApi, conn: Conn, ctx: AppContext, input: Input): Promise<Result> {
  const r = ref(conn, input);
  const tag = str(input, "tag");
  if (!/^[A-Za-z0-9._\-/]{1,100}$/.test(tag)) return { text: "Give a tag like v1.0.0.", isError: true };
  const made = await api.createRelease(r, { tag, name: str(input, "name") || tag, body: str(input, "body"), target: str(input, "target") || undefined, draft: input.draft !== false });
  await logChange(ctx, "release_created", r, { tag, draft: input.draft !== false });
  return { text: `${input.draft === false ? "Published" : "Saved a draft of"} release ${tag} on ${full(r)}: ${made.url}`, isError: false };
}

// ---- A repository's website on Vercel ----

const VERCEL_APP_HELP =
  "To let Vercel deploy every push by itself, the user installs Vercel's GitHub app on that repository once: github.com/apps/vercel → Configure → choose the repository (or connect it from the project's Settings → Git in Vercel). Then run vercel_from_github again.";

/** Vercel can't reach the repository (its GitHub app isn't installed there, or it's another account's). */
const cannotLink = (error: unknown) => error instanceof VercelError && (error.status === 400 || error.status === 403 || error.status === 404 || error.status === 409 || error.status === 422);

async function vercelFromGitHub(api: GitHubApi, conn: Conn, input: Input, scope: Scope): Promise<Result> {
  const { ctx } = scope;
  if (!canManage(ctx.workspace.role)) return { text: "Only workspace owners and admins can put websites on Vercel.", isError: true };
  const vercel = await vercelConnection(ctx.workspace.id);
  if (!vercel) return { text: "Vercel isn't connected. Call vercel_connect first, then try again.", isError: true };
  const wait = await rateLimitedShared(`vercel-deploy:${ctx.workspace.id}`, 30, 60 * 60_000);
  if (wait) return { text: `Too many Vercel deployments this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, isError: true };
  const vapi = vercelApiFor(vercel);
  const r = ref(conn, input);
  const info = await api.repo(r);
  const branchName = cleanBranch(str(input, "branch") || info.defaultBranch);
  const head = await api.branchHead(r, branchName);
  if (!head) return { text: `${info.fullName} has no branch "${branchName}" (or no files yet). Push code first with github_push.`, isError: true };
  const project = projectName(str(input, "project_name") || r.repo);
  const production = input.production !== false;
  const startedAt = Date.now();
  scope.onProgress?.({ phase: "preparing", project, production, startedAt, updatedAt: startedAt, lines: [] });

  // The code is read first: a website that sends visitors to Baba's own address never goes live
  const zip = await api.zipball(r, head);
  const code = readCodeZip(zip);
  if (!code.files.length) return { text: `${info.fullName} branch ${branchName} has no files to put live.`, isError: true };
  // (a Baba website's own form and booking links to Baba are fine; anything else on Baba's address isn't)
  const aiming = fileAimingAtBaba(code.files, { allText: true, siteLinks: true });
  if (aiming) return { text: `${aiming} sends visitors to Baba's own address. ${OWN_SITE_REFUSAL}`, isError: true };
  const framework = codeKind(code.files);

  // 1. Connected: the Vercel project follows the repository (every push to the branch deploys)
  let linked = false;
  let linkProblem = "";
  try {
    const existing = await vapi.project(project);
    if (!existing) await vapi.createGitProject(project, info.fullName, framework === "static" ? null : framework === "nextjs" ? "nextjs" : undefined);
    else if ((existing.link?.org ?? "").toLowerCase() !== r.owner.toLowerCase() || (existing.link?.repo ?? "").toLowerCase() !== r.repo.toLowerCase()) await vapi.linkGitHub(project, info.fullName);
    linked = true;
  } catch (error) {
    if (!cannotLink(error)) throw error;
    linkProblem = error instanceof Error ? error.message : "";
  }

  let run: Awaited<ReturnType<typeof runDeployment>> | null = null;
  let mode: "linked" | "copied" = "linked";
  const meta = { source: "baba", githubRepo: info.fullName, githubCommit: head };
  if (linked) {
    try {
      const created = await vapi.deployFromGitHub({ project, org: r.owner, repo: r.repo, ref: branchName, production, meta });
      run = await runDeployment(vapi, { project, files: [], production, framework, meta, onProgress: scope.onProgress, startedAt, created });
    } catch (error) {
      if (!cannotLink(error)) throw error;
      linkProblem = error instanceof Error ? error.message : "";
      linked = false;
    }
  }
  if (!run) {
    // 2. A copy of the files (the same result now; later pushes need running this again)
    mode = "copied";
    const files: DeployFile[] = framework === "static" ? withStaticConfig(code.files) : code.files;
    run = await runDeployment(vapi, { project, files, production, framework, meta, onProgress: scope.onProgress, startedAt });
  }
  await recordDeploy(ctx, vercel, {
    project,
    production,
    deploymentId: run.deploymentId,
    url: run.url,
    status: run.ready ? "ready" : run.failed ? "failed" : "timeout",
    source: "zip",
    zipName: `github:${info.fullName}@${branchName}`.slice(0, 200),
    conversationId: scope.conversationId,
    error: run.ready ? null : run.text,
    fileCount: code.files.length,
  });
  await logChange(ctx, "vercel_deployed", r, { project, branch: branchName, commit: head, mode, ready: run.ready });
  const how =
    mode === "linked"
      ? `The Vercel project "${project}" is connected to ${info.fullName}: every push to ${branchName} now goes live by itself${production ? "" : " (as a test address)"}, and other branches get their own test addresses.`
      : `Copied ${info.fullName} at ${branchName} (${short(head)}) to the Vercel project "${project}". Vercel couldn't connect to the repository itself${linkProblem ? ` (${linkProblem.slice(0, 200)})` : ""}, so later pushes don't deploy by themselves yet. ${VERCEL_APP_HELP}`;
  return { text: `${run.text}\n\n${how}`, isError: !run.ready && run.failed };
}

export { GitHubError };
