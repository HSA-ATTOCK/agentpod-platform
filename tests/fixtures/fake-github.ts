import { createHash } from "node:crypto";
import { zipSync } from "fflate";

/**
 * A small in-memory GitHub for tests: users, repositories with real-looking git data (blobs keyed by
 * git's own blob id, flat trees, commits, branch refs), contents, issues, pull requests, merges,
 * releases and zipballs. Follows the REST API shapes the client in src/lib/integrations/github-api.ts uses.
 * `handle` answers one request; `fetch` wraps it for unit tests; a stand-in run can serve it over http.
 */

type Entry = { sha: string; mode: string };
type Repo = {
  id: number;
  owner: string;
  name: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  refs: Map<string, string>;
  issues: { number: number; title: string; body: string; state: string; labels: string[]; user: string; comments: { user: string; body: string; at: string }[]; pull?: { head: string; base: string; merged: boolean; mergeSha?: string } }[];
  releases: { id: number; tag: string; name: string; body: string; draft: boolean }[];
};

export function fakeGitHub(options: { token?: string; login?: string; orgs?: string[]; scopes?: string | null; denyCreate?: boolean } = {}) {
  const token = options.token ?? "ghp_test_token_123456";
  const login = options.login ?? "annsbakery";
  const blobs = new Map<string, Uint8Array>();
  const trees = new Map<string, Map<string, Entry>>();
  const commits = new Map<string, { tree: string; parents: string[]; message: string; at: string }>();
  const repos = new Map<string, Repo>();
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let nextId = 100;
  let clock = Date.parse("2026-12-01T10:00:00Z");

  const sha1 = (s: string | Uint8Array) => createHash("sha1").update(s).digest("hex");
  const blobSha = (bytes: Uint8Array) => createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
  const putBlob = (bytes: Uint8Array) => {
    const sha = blobSha(bytes);
    blobs.set(sha, bytes);
    return sha;
  };
  const putTree = (entries: Map<string, Entry>) => {
    const sha = sha1(JSON.stringify([...entries].sort()));
    trees.set(sha, new Map(entries));
    return sha;
  };
  const putCommit = (tree: string, parents: string[], message: string) => {
    const at = new Date((clock += 60_000)).toISOString();
    const sha = sha1(`${tree}${parents.join()}${message}${at}`);
    commits.set(sha, { tree, parents, message, at });
    return sha;
  };
  const filesAt = (repo: Repo, ref: string) => {
    const head = repo.refs.get(ref) ?? (commits.has(ref) ? ref : undefined);
    if (!head) return null;
    return trees.get(commits.get(head)!.tree)!;
  };

  function addRepo(owner: string, name: string, init: Record<string, string> | null, extra: Partial<Repo> = {}) {
    const repo: Repo = { id: nextId++, owner, name, private: true, description: null, defaultBranch: "main", refs: new Map(), issues: [], releases: [], ...extra };
    if (init) {
      const entries = new Map<string, Entry>();
      for (const [path, text] of Object.entries(init)) entries.set(path, { sha: putBlob(new TextEncoder().encode(text)), mode: "100644" });
      repo.refs.set("main", putCommit(putTree(entries), [], "Initial commit"));
    }
    repos.set(`${owner}/${name}`.toLowerCase(), repo);
    return repo;
  }

  const repoJson = (r: Repo) => ({
    id: r.id,
    name: r.name,
    full_name: `${r.owner}/${r.name}`,
    owner: { login: r.owner },
    private: r.private,
    description: r.description,
    default_branch: r.defaultBranch,
    html_url: `https://github.com/${r.owner}/${r.name}`,
    pushed_at: "2026-12-01T10:00:00Z",
    permissions: { admin: true, push: true, pull: true },
    archived: false,
  });

  type Answer = { status: number; json?: unknown; bytes?: Uint8Array; headers?: Record<string, string> };
  const ok = (json: unknown, status = 200): Answer => ({ status, json });
  const fail = (status: number, message: string): Answer => ({ status, json: { message } });

  function handle(method: string, rawUrl: string, auth: string | null, body: Record<string, unknown> | null): Answer {
    const url = new URL(rawUrl, "https://api.github.test");
    const path = decodeURIComponent(url.pathname);
    calls.push({ method, path, body: body ?? undefined });
    if (auth !== `Bearer ${token}`) return fail(401, "Bad credentials");

    if (method === "GET" && path === "/user") return { status: 200, json: { login, id: 1, name: "Ann", email: null }, headers: options.scopes === null ? {} : { "x-oauth-scopes": options.scopes ?? "repo, read:org" } };
    if (method === "GET" && path === "/user/orgs") return ok((options.orgs ?? []).map((o) => ({ login: o })));
    if (method === "GET" && path === "/user/repos") return ok([...repos.values()].map(repoJson));
    let m = /^\/(?:user|orgs\/([^/]+))\/repos$/.exec(path);
    if (method === "POST" && m) {
      if (options.denyCreate) return fail(403, "Resource not accessible by personal access token");
      const owner = m[1] ?? login;
      const name = String(body?.name ?? "");
      if (repos.has(`${owner}/${name}`.toLowerCase())) return { status: 422, json: { message: "Repository creation failed.", errors: [{ resource: "Repository", code: "custom", field: "name", message: "name already exists on this account" }] } };
      const r = addRepo(owner, name, body?.auto_init ? { "README.md": `# ${name}\n` } : null, { private: body?.private !== false, description: (body?.description as string) ?? null });
      return ok(repoJson(r), 201);
    }

    m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    if (!m) return fail(404, "Not Found");
    const repo = repos.get(`${m[1]}/${m[2]}`.toLowerCase());
    if (!repo) return fail(404, "Not Found");
    const rest = m[3] ?? "";
    const empty = repo.refs.size === 0;

    if (method === "GET" && rest === "") return ok(repoJson(repo));
    if (rest.startsWith("/git/") && empty && !(method === "GET" && rest.startsWith("/git/ref/"))) return fail(409, "Git Repository is empty.");

    if (method === "GET" && (m = /^\/git\/ref\/heads\/(.+)$/.exec(rest))) {
      if (empty) return fail(409, "Git Repository is empty.");
      const sha = repo.refs.get(m[1]);
      return sha ? ok({ ref: `refs/heads/${m[1]}`, object: { sha, type: "commit" } }) : fail(404, "Not Found");
    }
    if (method === "PATCH" && (m = /^\/git\/refs\/heads\/(.+)$/.exec(rest))) {
      const current = repo.refs.get(m[1]);
      const next = String(body?.sha);
      if (!current) return fail(422, "Reference does not exist");
      // Not a fast-forward without force: refused (as GitHub does)
      let walk: string | undefined = next;
      let fastForward = false;
      while (walk) {
        if (walk === current) {
          fastForward = true;
          break;
        }
        walk = commits.get(walk)?.parents[0];
      }
      if (!fastForward && body?.force !== true) return fail(422, "Update is not a fast forward");
      repo.refs.set(m[1], next);
      return ok({ object: { sha: next } });
    }
    if (method === "POST" && rest === "/git/refs") {
      const name = String(body?.ref).replace(/^refs\/heads\//, "");
      if (repo.refs.has(name)) return fail(422, "Reference already exists");
      repo.refs.set(name, String(body?.sha));
      return ok({ ref: body?.ref, object: { sha: body?.sha } }, 201);
    }
    if (method === "GET" && (m = /^\/git\/commits\/(.+)$/.exec(rest))) {
      const c = commits.get(m[1]);
      return c ? ok({ sha: m[1], tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })), message: c.message }) : fail(404, "Not Found");
    }
    if (method === "GET" && (m = /^\/git\/trees\/(.+)$/.exec(rest))) {
      const t = trees.get(m[1]) ?? (repo.refs.has(m[1]) || commits.has(m[1]) ? filesAt(repo, m[1]) : null);
      if (!t) return fail(404, "Not Found");
      const sha = trees.has(m[1]) ? m[1] : commits.get(repo.refs.get(m[1]) ?? m[1])!.tree;
      return ok({ sha, truncated: false, tree: [...t].map(([p, e]) => ({ path: p, mode: e.mode, type: "blob", sha: e.sha, size: blobs.get(e.sha)?.byteLength ?? 0 })) });
    }
    if (method === "GET" && (m = /^\/git\/blobs\/(.+)$/.exec(rest))) {
      const b = blobs.get(m[1]);
      return b ? ok({ sha: m[1], content: Buffer.from(b).toString("base64"), encoding: "base64" }) : fail(404, "Not Found");
    }
    if (method === "POST" && rest === "/git/blobs") return ok({ sha: putBlob(new Uint8Array(Buffer.from(String(body?.content), "base64"))) }, 201);
    if (method === "POST" && rest === "/git/trees") {
      const base = body?.base_tree ? trees.get(String(body.base_tree)) : new Map<string, Entry>();
      if (!base) return fail(422, "base_tree not found");
      const next = new Map(base);
      for (const e of (body?.tree as { path: string; mode: string; sha: string | null }[]) ?? []) {
        if (e.sha === null) {
          if (!next.delete(e.path)) return fail(422, `path ${e.path} not in base tree`);
        } else {
          if (!blobs.has(e.sha)) return fail(422, "blob missing");
          next.set(e.path, { sha: e.sha, mode: e.mode });
        }
      }
      return ok({ sha: putTree(next) }, 201);
    }
    if (method === "POST" && rest === "/git/commits") {
      if (!trees.has(String(body?.tree))) return fail(422, "tree missing");
      const sha = putCommit(String(body?.tree), (body?.parents as string[]) ?? [], String(body?.message));
      return ok({ sha, html_url: `https://github.com/${repo.owner}/${repo.name}/commit/${sha}` }, 201);
    }
    if ((m = /^\/contents\/(.*)$/.exec(rest))) {
      const p = m[1];
      if (method === "PUT") {
        const branch = String(body?.branch ?? repo.defaultBranch);
        const head = repo.refs.get(branch);
        const entries = new Map(head ? trees.get(commits.get(head)!.tree)! : []);
        entries.set(p, { sha: putBlob(new Uint8Array(Buffer.from(String(body?.content), "base64"))), mode: "100644" });
        repo.refs.set(branch, putCommit(putTree(entries), head ? [head] : [], String(body?.message)));
        return ok({ content: { path: p } }, 201);
      }
      const t = empty ? null : filesAt(repo, url.searchParams.get("ref") || repo.defaultBranch);
      if (!t) return fail(404, "This repository is empty.");
      const file = t.get(p);
      if (file) {
        const bytes = blobs.get(file.sha)!;
        const big = bytes.byteLength > 1024 * 1024;
        return ok({ type: "file", path: p, size: bytes.byteLength, sha: file.sha, content: big ? "" : Buffer.from(bytes).toString("base64"), encoding: big ? "none" : "base64" });
      }
      const prefix = p ? `${p}/` : "";
      const children = new Map<string, { type: string; size: number }>();
      for (const [fp, e] of t) {
        if (!fp.startsWith(prefix)) continue;
        const rest2 = fp.slice(prefix.length);
        const [first, ...more] = rest2.split("/");
        children.set(prefix + first, more.length ? { type: "dir", size: 0 } : { type: "file", size: blobs.get(e.sha)!.byteLength });
      }
      if (!children.size) return fail(404, "Not Found");
      return ok([...children].map(([cp, c]) => ({ path: cp, type: c.type, size: c.size, sha: "x" })));
    }
    if (method === "GET" && rest === "/branches") return ok([...repo.refs].map(([name, sha]) => ({ name, commit: { sha }, protected: false })));
    if (method === "GET" && rest === "/commits") {
      let sha = repo.refs.get(url.searchParams.get("sha") || repo.defaultBranch);
      const list = [];
      while (sha && list.length < Number(url.searchParams.get("per_page") ?? 30)) {
        const c = commits.get(sha)!;
        list.push({ sha, html_url: `https://github.com/x/commit/${sha}`, commit: { message: c.message, author: { name: "Ann", date: c.at } } });
        sha = c.parents[0];
      }
      return ok(list);
    }
    if (method === "GET" && (m = /^\/zipball\/(.+)$/.exec(rest))) {
      const t = filesAt(repo, m[1]);
      if (!t) return fail(404, "Not Found");
      const files: Record<string, Uint8Array> = {};
      for (const [p, e] of t) files[`${repo.owner}-${repo.name}-abc1234/${p}`] = blobs.get(e.sha)!;
      return { status: 200, bytes: zipSync(files) };
    }
    // Issues and pull requests share numbers, as on GitHub
    const toIssue = (i: Repo["issues"][number]) => ({
      number: i.number,
      title: i.title,
      body: i.body,
      state: i.state,
      user: { login: i.user },
      labels: i.labels.map((name) => ({ name })),
      comments: i.comments.length,
      html_url: `https://github.com/${repo.owner}/${repo.name}/${i.pull ? "pull" : "issues"}/${i.number}`,
      updated_at: "2026-12-01T10:00:00Z",
      ...(i.pull ? { pull_request: {} } : {}),
    });
    if (method === "GET" && rest === "/issues") {
      const state = url.searchParams.get("state") ?? "open";
      return ok(repo.issues.filter((i) => state === "all" || i.state === state).map(toIssue));
    }
    if (method === "POST" && rest === "/issues") {
      const i = { number: repo.issues.length + 1, title: String(body?.title), body: String(body?.body ?? ""), state: "open", labels: (body?.labels as string[]) ?? [], user: login, comments: [] };
      repo.issues.push(i);
      return ok(toIssue(i), 201);
    }
    if ((m = /^\/issues\/(\d+)(\/comments)?$/.exec(rest))) {
      const i = repo.issues.find((x) => x.number === Number(m![1]));
      if (!i) return fail(404, "Not Found");
      if (m[2] && method === "GET") return ok(i.comments.map((c) => ({ user: { login: c.user }, body: c.body, created_at: c.at })));
      if (m[2] && method === "POST") {
        i.comments.push({ user: login, body: String(body?.body), at: "2026-12-01T10:00:00Z" });
        return ok({ html_url: `https://github.com/x/issues/${i.number}#c${i.comments.length}` }, 201);
      }
      if (method === "PATCH") {
        if (body?.state) i.state = String(body.state);
        return ok(toIssue(i));
      }
      return ok(toIssue(i));
    }
    const toPull = (i: Repo["issues"][number]) => ({
      number: i.number,
      title: i.title,
      body: i.body,
      state: i.state,
      user: { login: i.user },
      head: { ref: i.pull!.head, sha: repo.refs.get(i.pull!.head) ?? "" },
      base: { ref: i.pull!.base },
      merged: i.pull!.merged,
      merged_at: i.pull!.merged ? "2026-12-01T11:00:00Z" : null,
      mergeable: true,
      draft: false,
      html_url: `https://github.com/${repo.owner}/${repo.name}/pull/${i.number}`,
      updated_at: "2026-12-01T10:00:00Z",
    });
    if (method === "GET" && rest === "/pulls") {
      const state = url.searchParams.get("state") ?? "open";
      return ok(repo.issues.filter((i) => i.pull && (state === "all" || i.state === state)).map(toPull));
    }
    if (method === "POST" && rest === "/pulls") {
      const head = String(body?.head);
      const base = String(body?.base);
      if (!repo.refs.has(head) || !repo.refs.has(base)) return fail(422, "Validation Failed");
      const i = { number: repo.issues.length + 1, title: String(body?.title), body: String(body?.body ?? ""), state: "open", labels: [], user: login, comments: [], pull: { head, base, merged: false } };
      repo.issues.push(i);
      return ok(toPull(i), 201);
    }
    if ((m = /^\/pulls\/(\d+)(\/files|\/merge)?$/.exec(rest))) {
      const i = repo.issues.find((x) => x.number === Number(m![1]) && x.pull);
      if (!i) return fail(404, "Not Found");
      if (m[2] === "/files") {
        const a = filesAt(repo, i.pull!.base)!;
        const b = filesAt(repo, i.pull!.head)!;
        const out = [];
        for (const [p, e] of b) if (a.get(p)?.sha !== e.sha) out.push({ filename: p, status: a.has(p) ? "modified" : "added", additions: 1, deletions: a.has(p) ? 1 : 0, patch: "@@ -1 +1 @@" });
        for (const p of a.keys()) if (!b.has(p)) out.push({ filename: p, status: "removed", additions: 0, deletions: 1 });
        return ok(out);
      }
      if (m[2] === "/merge" && method === "PUT") {
        if (i.state !== "open") return fail(405, "Pull Request is not mergeable");
        const headSha = repo.refs.get(i.pull!.head)!;
        const baseSha = repo.refs.get(i.pull!.base)!;
        const sha = putCommit(commits.get(headSha)!.tree, [baseSha, headSha], `Merge pull request #${i.number}`);
        repo.refs.set(i.pull!.base, sha);
        i.pull!.merged = true;
        i.pull!.mergeSha = sha;
        i.state = "closed";
        return ok({ sha, merged: true, message: "Pull Request successfully merged" });
      }
      if (method === "PATCH") {
        if (body?.state) i.state = String(body.state);
        return ok(toPull(i));
      }
      return ok(toPull(i));
    }
    if (method === "GET" && (m = /^\/compare\/(.+)\.\.\.(.+)$/.exec(rest))) {
      const a = filesAt(repo, m[1]);
      const b = filesAt(repo, m[2]);
      if (!a || !b) return fail(404, "Not Found");
      const files = [];
      for (const [p, e] of b) if (a.get(p)?.sha !== e.sha) files.push({ filename: p, status: a.has(p) ? "modified" : "added", additions: 1, deletions: 0 });
      return ok({ status: "ahead", ahead_by: 1, behind_by: 0, commits: [], files });
    }
    if (method === "GET" && rest === "/releases") return ok(repo.releases.map((x) => ({ id: x.id, tag_name: x.tag, name: x.name, draft: x.draft, prerelease: false, published_at: null, html_url: `https://github.com/x/releases/${x.tag}` })));
    if (method === "POST" && rest === "/releases") {
      const x = { id: nextId++, tag: String(body?.tag_name), name: String(body?.name ?? ""), body: String(body?.body ?? ""), draft: body?.draft === true };
      repo.releases.push(x);
      return ok({ id: x.id, html_url: `https://github.com/x/releases/${x.tag}` }, 201);
    }
    return fail(404, "Not Found");
  }

  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const answer = handle(init?.method ?? "GET", url, headers.get("authorization"), body);
    if (answer.bytes) return new Response(answer.bytes as BodyInit, { status: answer.status, headers: answer.headers });
    return new Response(answer.json === undefined ? null : JSON.stringify(answer.json), { status: answer.status, headers: { "content-type": "application/json", ...answer.headers } });
  }) as typeof fetch;

  /** The files on a branch, as text. */
  const read = (fullName: string, branch = "main") => {
    const repo = repos.get(fullName.toLowerCase());
    const t = repo ? filesAt(repo, branch) : null;
    return t ? Object.fromEntries([...t].map(([p, e]) => [p, new TextDecoder().decode(blobs.get(e.sha))])) : null;
  };

  return { handle, fetch: fakeFetch, addRepo, repos, commits, calls, read, token, login };
}
