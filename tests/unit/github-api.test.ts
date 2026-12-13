import assert from "node:assert/strict";
import { test } from "node:test";
import { zipSync } from "fflate";
import { checkPushFiles, cleanBranch, codeKind, createGitHubApi, gitBlobSha, GitHubError, parseRepo, readCodeZip, repoName } from "../../src/lib/integrations/github-api";
import { fakeGitHub } from "../fixtures/fake-github";

const enc = (s: string) => new TextEncoder().encode(s);
const files = (o: Record<string, string>) => Object.entries(o).map(([path, text]) => ({ path, bytes: enc(text) }));
const setup = (opts: Parameters<typeof fakeGitHub>[0] = {}) => {
  const gh = fakeGitHub(opts);
  return { gh, api: createGitHubApi(gh.token, { fetch: gh.fetch, baseUrl: "https://api.github.test", sleep: async () => {} }) };
};

test("repository names, branches and paths are read safely", () => {
  assert.deepEqual(parseRepo("annsbakery/website"), { owner: "annsbakery", repo: "website" });
  assert.deepEqual(parseRepo("https://github.com/annsbakery/website.git"), { owner: "annsbakery", repo: "website" });
  assert.deepEqual(parseRepo("git@github.com:annsbakery/website.git"), { owner: "annsbakery", repo: "website" });
  assert.deepEqual(parseRepo("website", "ann"), { owner: "ann", repo: "website" });
  assert.throws(() => parseRepo("website"), GitHubError);
  assert.throws(() => parseRepo("ann/.."), GitHubError);
  assert.throws(() => parseRepo("bad owner/x"), GitHubError);
  assert.equal(repoName("Ann's Bakery site"), "Anns-Bakery-site");
  assert.throws(() => repoName("  ...  "), GitHubError);
  assert.equal(cleanBranch("refs/heads/feature/new-menu"), "feature/new-menu");
  for (const bad of ["", "a..b", "with space", "end.", "/start", "x.lock", "a~b", "a//b"]) assert.throws(() => cleanBranch(bad), GitHubError, bad);
});

test("what gets pushed: no secrets, dependencies or bad paths; git's own blob ids", () => {
  // git hash-object of "hello\n"
  assert.equal(gitBlobSha(enc("hello\n")), "ce013625030ba8dba906f756967f9e9ca394464a");
  const { files: out, skipped } = checkPushFiles(files({ "index.html": "<h1>", ".env": "KEY=1", ".env.example": "KEY=", "node_modules/x/i.js": "", "css/a.css": "a" }));
  assert.deepEqual(out.map((f) => f.path).sort(), [".env.example", "css/a.css", "index.html"]);
  assert.deepEqual(skipped.sort(), [".env", "node_modules/x/i.js"]);
  assert.throws(() => checkPushFiles(files({ "../x": "" })), /isn't a valid file path/);
  assert.throws(() => checkPushFiles(files({ ".git/config": "" })), /isn't a valid file path/);
  assert.throws(() => checkPushFiles(files({ ".env": "" })), /Nothing left/);
  assert.throws(() => checkPushFiles([]), /no files/);
});

test("zips: one top folder is removed, secrets left out; app or static site", () => {
  const zip = zipSync({ "site/index.html": enc("<h1>"), "site/.env.local": enc("X=1"), "site/img/a.png": new Uint8Array([0, 1]) });
  const read = readCodeZip(zip);
  assert.deepEqual(read.files.map((f) => f.path).sort(), ["img/a.png", "index.html"]);
  assert.deepEqual(read.skipped, ["site/.env.local"]);
  assert.equal(codeKind(read.files), "static");
  assert.equal(codeKind(files({ "package.json": JSON.stringify({ scripts: { build: "next build" }, dependencies: { next: "15" } }) })), "nextjs");
  assert.equal(codeKind(files({ "package.json": JSON.stringify({ scripts: { build: "vite build" } }) })), "auto");
  assert.equal(codeKind(files({ "package.json": JSON.stringify({ scripts: {} }) })), "static");
  // Files at the top and in a folder: nothing removed
  assert.deepEqual(readCodeZip(zipSync({ "a.html": enc("a"), "b/c.html": enc("c") })).files.map((f) => f.path).sort(), ["a.html", "b/c.html"]);
  assert.throws(() => readCodeZip(enc("not a zip")), /couldn't be opened/);
});

test("connects: who, scopes, repositories; a wrong token is explained", async () => {
  const { gh, api } = setup();
  gh.addRepo("annsbakery", "website", { "index.html": "old" });
  const user = await api.user();
  assert.equal(user.login, "annsbakery");
  assert.deepEqual(user.scopes, ["repo", "read:org"]);
  assert.equal((await api.repos()).map((r) => r.fullName).join(), "annsbakery/website");
  const bad = createGitHubApi("wrong", { fetch: gh.fetch, baseUrl: "https://api.github.test", sleep: async () => {} });
  await assert.rejects(bad.user(), /refused the token/);
  assert.equal(await api.findRepo({ owner: "annsbakery", repo: "nope" }), null);
  // Fine-grained tokens list no scopes
  assert.equal((await setup({ scopes: null }).api.user()).scopes, null);
});

test("creates a repository with a first commit; a taken name or missing permission is explained", async () => {
  const { gh, api } = setup();
  const repo = await api.createRepo({ name: "Bakery site", private: true, description: "Ann's website" });
  assert.equal(repo.fullName, "annsbakery/Bakery-site");
  assert.equal(repo.private, true);
  assert.deepEqual(Object.keys(gh.read("annsbakery/Bakery-site")!), ["README.md"]);
  await assert.rejects(api.createRepo({ name: "Bakery site", private: true }), /didn't accept it: .*already exists/);
  await assert.rejects(setup({ denyCreate: true }).api.createRepo({ name: "x", private: true }), /isn't allowed to do this/);
});

test("pushes many files as one commit; unchanged files aren't uploaded again; replace removes others", async () => {
  const { gh, api } = setup();
  gh.addRepo("annsbakery", "website", { "index.html": "old", "about.html": "about", "keep.txt": "k" });
  const ref = { owner: "annsbakery", repo: "website" };
  const before = (await api.branches(ref))[0].sha;
  const first = await api.pushFiles(ref, { branch: "main", message: "Website version 2", mode: "replace", files: files({ "index.html": "new", "about.html": "about", "css/site.css": "body{}" }) });
  assert.equal(first.previous, before);
  assert.deepEqual(first.added, ["css/site.css"]);
  assert.deepEqual(first.changed, ["index.html"]);
  assert.deepEqual(first.removed, ["keep.txt"]);
  assert.deepEqual(gh.read("annsbakery/website"), { "index.html": "new", "about.html": "about", "css/site.css": "body{}" });
  // Only the two new contents were uploaded (about.html was already there)
  assert.equal(gh.calls.filter((c) => c.method === "POST" && c.path.endsWith("/git/blobs")).length, 2);
  // The branch moved without force
  const patch = gh.calls.find((c) => c.method === "PATCH");
  assert.equal((patch?.body as { force: boolean }).force, false);
  // The same again: nothing changes, no commit
  const again = await api.pushFiles(ref, { branch: "main", message: "again", mode: "replace", files: files({ "index.html": "new", "about.html": "about", "css/site.css": "body{}" }) });
  assert.equal(again.commit, null);
  // merge: adds one, removes one, keeps the rest
  await api.pushFiles(ref, { branch: "main", message: "Add menu", mode: "merge", files: files({ "menu.html": "menu" }), remove: ["about.html"] });
  assert.deepEqual(Object.keys(gh.read("annsbakery/website")!).sort(), ["css/site.css", "index.html", "menu.html"]);
  // Undo: a new commit with the files as before (history kept)
  const restored = await api.restoreCommit(ref, { branch: "main", commitSha: before });
  assert.ok(restored.commit);
  assert.deepEqual(gh.read("annsbakery/website"), { "index.html": "old", "about.html": "about", "keep.txt": "k" });
  // first, version 2, menu, restore (the repeat made none)
  assert.equal((await api.commits(ref)).length, 4);
});

test("pushes to an empty repository and to a new branch", async () => {
  const { gh, api } = setup();
  gh.addRepo("annsbakery", "empty", null);
  const ref = { owner: "annsbakery", repo: "empty" };
  const out = await api.pushFiles(ref, { branch: "main", message: "First version", mode: "replace", files: files({ "index.html": "hi" }) });
  assert.ok(out.commit);
  // The starter README is replaced (replace mode)
  assert.deepEqual(gh.read("annsbakery/empty"), { "index.html": "hi" });
  const branch = await api.pushFiles(ref, { branch: "new-menu", message: "Menu", mode: "merge", files: files({ "menu.html": "m" }) });
  assert.equal(branch.branch, "new-menu");
  assert.deepEqual(gh.read("annsbakery/empty", "new-menu"), { "index.html": "hi", "menu.html": "m" });
  assert.deepEqual(gh.read("annsbakery/empty"), { "index.html": "hi" });
});

test("someone else pushed meanwhile: the update is refused, nothing lost", async () => {
  const { gh, api } = setup();
  const repo = gh.addRepo("annsbakery", "website", { "index.html": "old" });
  const ref = { owner: "annsbakery", repo: "website" };
  // Between reading the branch and moving it, someone else's commit lands
  const realFetch = gh.fetch;
  let raced = false;
  const racing = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!raced && init?.method === "PATCH") {
      raced = true;
      await createGitHubApi(gh.token, { fetch: realFetch, baseUrl: "https://api.github.test" }).pushFiles(ref, { branch: "main", message: "theirs", mode: "merge", files: files({ "theirs.txt": "t" }) });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  const api2 = createGitHubApi(gh.token, { fetch: racing, baseUrl: "https://api.github.test", sleep: async () => {} });
  await assert.rejects(api2.pushFiles(ref, { branch: "main", message: "mine", mode: "replace", files: files({ "index.html": "mine" }) }), /didn't accept it: Update is not a fast forward/);
  assert.equal(gh.read("annsbakery/website")!["theirs.txt"], "t");
  void repo;
  void api;
});

test("reads files, folders, issues, pull requests; creates, comments, merges and closes", async () => {
  const { gh, api } = setup();
  gh.addRepo("annsbakery", "website", { "README.md": "# Hi", "src/app.js": "x", "src/lib/a.js": "y" });
  const ref = { owner: "annsbakery", repo: "website" };
  const readme = await api.contents(ref, "README.md");
  assert.equal(readme.kind === "file" && new TextDecoder().decode(readme.bytes), "# Hi");
  const dir = await api.contents(ref, "src");
  assert.deepEqual(dir.kind === "dir" && dir.entries.map((e) => `${e.path}:${e.type}`).sort(), ["src/app.js:file", "src/lib:dir"]);
  assert.equal((await api.tree(ref, "main")).files.length, 3);

  const issue = await api.createIssue(ref, { title: "Menu prices wrong", body: "Croissant is £2", labels: ["bug"] });
  await api.comment(ref, issue.number, "Fixed in the next version");
  assert.equal((await api.issue(ref, issue.number)).comments[0].body, "Fixed in the next version");
  await api.setIssueState(ref, issue.number, "closed");
  assert.equal((await api.issues(ref, "open")).length, 0);
  assert.equal((await api.issues(ref, "closed"))[0].labels[0], "bug");

  await api.pushFiles(ref, { branch: "fix-prices", message: "Fix prices", mode: "merge", files: files({ "src/app.js": "fixed" }) });
  const pr = await api.createPull(ref, { title: "Fix prices", head: "fix-prices", base: "main" });
  // Pull requests aren't listed as issues
  assert.equal((await api.issues(ref, "all")).length, 1);
  const detail = await api.pull(ref, pr.number);
  assert.deepEqual(detail.files.map((f) => `${f.path}:${f.status}`), ["src/app.js:modified"]);
  const cmp = await api.compare(ref, "main", "fix-prices");
  assert.deepEqual(cmp.files.map((f) => f.path), ["src/app.js"]);
  assert.equal((await api.mergePull(ref, pr.number, "squash")).merged, true);
  assert.equal(gh.read("annsbakery/website")!["src/app.js"], "fixed");
  assert.equal((await api.pulls(ref, "all"))[0].state, "merged");
  await assert.rejects(api.mergePull(ref, pr.number), GitHubError);

  const rel = await api.createRelease(ref, { tag: "v1.0", name: "First", body: "Notes", draft: true });
  assert.ok(rel.url.includes("v1.0"));
  assert.equal((await api.releases(ref))[0].draft, true);
});

test("downloads the code as a zip, ready for a host", async () => {
  const { gh, api } = setup();
  gh.addRepo("annsbakery", "website", { "index.html": "<h1>Hi</h1>", "img/logo.svg": "<svg/>" });
  const zip = await api.zipball({ owner: "annsbakery", repo: "website" }, "main");
  const read = readCodeZip(zip);
  assert.deepEqual(read.files.map((f) => f.path).sort(), ["img/logo.svg", "index.html"]);
});

test("busy GitHub (502) is tried again; a 404 is explained", async () => {
  const { gh } = setup();
  gh.addRepo("annsbakery", "website", { "a.txt": "a" });
  let failures = 2;
  const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
    if (failures-- > 0) return new Response("bad gateway", { status: 502 });
    return gh.fetch(input, init);
  }) as typeof fetch;
  const api = createGitHubApi(gh.token, { fetch: flaky, baseUrl: "https://api.github.test", sleep: async () => {} });
  assert.equal((await api.repo({ owner: "annsbakery", repo: "website" })).name, "website");
  await assert.rejects(api.repo({ owner: "annsbakery", repo: "nope" }), /isn't there, or the token can't see it/);
});
