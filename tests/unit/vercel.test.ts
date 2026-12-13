import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import {
  cleanDomain,
  cardLines,
  createVercelApi,
  deployPhase,
  domainAddedText,
  domainCheckText,
  pathRewrites,
  pathRuleClashes,
  pathRuleName,
  projectForDomain,
  projectName,
  publicUrl,
  readSourceZip,
  runDeployment,
  skipSourcePath,
  vercelEnvRequest,
  VercelError,
  vercelSiteOrigins,
  withStaticConfig,
} from "../../src/lib/integrations/vercel-api";
import type { DeployProgress } from "../../src/types/chat";

/**
 * A fake Vercel that answers like api.vercel.com (shapes from Vercel's official SDK): it keeps
 * uploaded files by SHA-1, refuses deployments that name files it doesn't have ("missing_files"),
 * and moves each deployment through QUEUED → BUILDING → READY (or ERROR) as it's polled.
 */
function fakeVercel(options: { token?: string; failBuild?: boolean; forgetFirstUpload?: boolean; flakyUploads?: number; buildingPolls?: number; logLines?: string[]; envListFails?: boolean; noGitAccess?: boolean } = {}) {
  const token = options.token ?? "good-token";
  const stored = new Map<string, Uint8Array>();
  const projects = new Map<string, { id: string; name: string; framework: string | null; link?: { type: string; org: string; repo: string } | null; env: { key: string; value: string; type: string; target: string[] }[]; domains: string[] }>();
  const deployments = new Map<string, { id: string; url: string; name: string; target: string | null; polls: number; body: Record<string, unknown> }>();
  const calls: { method: string; path: string; query: URLSearchParams; headers: Headers; body?: unknown }[] = [];
  let flaky = options.flakyUploads ?? 0;
  let forget = options.forgetFirstUpload ?? false;

  const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  const error = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => json(status, { error: { code, message, ...extra } });
  const findProject = (idOrName: string) => projects.get(idOrName) ?? [...projects.values()].find((x) => x.id === idOrName);
  // Vercel gives each setting an id; the list hides the values (decrypt=true is being retired), one setting's own address gives it in full
  const envId = (index: number) => `env_${index + 1}`;

  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    const method = init.method ?? "GET";
    const raw = init.body;
    const body = typeof raw === "string" ? JSON.parse(raw) : raw;
    calls.push({ method, path: url.pathname, query: url.searchParams, headers, body });
    if (headers.get("authorization") !== `Bearer ${token}`) return error(403, "forbidden", "Not authorized", { invalidToken: true });
    const p = url.pathname;

    if (method === "GET" && p === "/v2/user") return json(200, { user: { id: "u1", username: "baker", email: "baker@example.test", name: "Baker", defaultTeamId: null } });
    if (method === "GET" && p === "/v2/teams") return json(200, { teams: [{ id: "team_1", slug: "acme", name: "Acme Ltd" }] });
    if (method === "GET" && p === "/v10/projects") return json(200, { projects: [...projects.values()].map((x) => ({ id: x.id, name: x.name, framework: x.framework, targets: { production: { alias: [`${x.name}.vercel.app`, ...x.domains] } } })) });
    let m = p.match(/^\/v9\/projects\/([^/]+)$/);
    if (method === "GET" && m) {
      const project = projects.get(decodeURIComponent(m[1]));
      return project ? json(200, { id: project.id, name: project.name, framework: project.framework, link: project.link ?? null, targets: { production: { alias: [`${project.name}.vercel.app`, ...project.domains] } } }) : error(404, "not_found", "Project not found");
    }
    if (method === "POST" && p === "/v11/projects") {
      const b = body as { name: string; framework?: string | null; gitRepository?: { type: string; repo: string } };
      if (projects.has(b.name)) return error(409, "conflict", "Project already exists");
      // Vercel's GitHub app has to be on the repository for a connected project
      if (b.gitRepository && options.noGitAccess) return error(400, "bad_request", "To link a GitHub repository, you need to install the GitHub integration first.");
      const [org, repo] = b.gitRepository?.repo.split("/") ?? [];
      projects.set(b.name, { id: `prj_${projects.size + 1}`, name: b.name, framework: b.framework ?? null, link: b.gitRepository ? { type: "github", org, repo } : null, env: [], domains: [] });
      return json(200, { id: `prj_${projects.size}`, name: b.name });
    }
    if (method === "POST" && p === "/v2/files") {
      if (flaky > 0) {
        flaky--;
        return error(503, "unavailable", "Try again");
      }
      const bytes = body as Uint8Array;
      const sha = headers.get("x-now-digest") ?? "";
      if (createHash("sha1").update(bytes).digest("hex") !== sha) return error(400, "invalid_digest", "Digest doesn't match");
      if (Number(headers.get("x-now-size")) !== bytes.byteLength) return error(400, "invalid_size", "Size doesn't match");
      if (forget) forget = false;
      else stored.set(sha, bytes);
      return json(200, {});
    }
    m = p.match(/^\/v9\/projects\/([^/]+)\/link$/);
    if (method === "POST" && m) {
      const project = projects.get(decodeURIComponent(m[1]));
      if (!project) return error(404, "not_found", "Project not found");
      if (options.noGitAccess) return error(400, "bad_request", "To link a GitHub repository, you need to install the GitHub integration first.");
      const [org, repo] = (body as { repo: string }).repo.split("/");
      project.link = { type: "github", org, repo };
      return json(200, { id: project.id, name: project.name, link: project.link });
    }
    if (method === "POST" && p === "/v13/deployments" && (body as { gitSource?: unknown }).gitSource) {
      const b = body as { name: string; project: string; target?: string; gitSource: { type: string; org: string; repo: string; ref: string } };
      const project = findProject(b.project);
      if (!project?.link || project.link.org !== b.gitSource.org || project.link.repo !== b.gitSource.repo) return error(400, "incorrect_git_source_info", "The project isn't connected to that repository.");
      const id = `dpl_${deployments.size + 1}`;
      deployments.set(id, { id, url: `${b.name}-git${deployments.size + 1}.vercel.app`, name: b.name, target: b.target ?? null, polls: 0, body: b });
      return json(200, { id, url: `${b.name}-git${deployments.size}.vercel.app`, readyState: "QUEUED", target: b.target ?? null, alias: [], projectId: project.id });
    }
    if (method === "POST" && p === "/v13/deployments") {
      const b = body as { name: string; project: string; target?: string; files: { file: string; sha: string; size: number }[] };
      const missing = b.files.filter((f) => !stored.has(f.sha)).map((f) => f.sha);
      if (missing.length) return error(400, "missing_files", "Missing files", { missing });
      const id = `dpl_${deployments.size + 1}`;
      deployments.set(id, { id, url: `${b.name}-abc${deployments.size + 1}.vercel.app`, name: b.name, target: b.target ?? null, polls: 0, body: b });
      return json(200, { id, url: `${b.name}-abc${deployments.size}.vercel.app`, readyState: "QUEUED", target: b.target ?? null, alias: [], projectId: findProject(b.project)?.id ?? b.project });
    }
    m = p.match(/^\/v13\/deployments\/([^/]+)$/);
    if (method === "GET" && m) {
      const d = deployments.get(m[1]);
      if (!d) return error(404, "not_found", "Deployment not found");
      d.polls++;
      const building = d.polls <= (options.buildingPolls ?? 1);
      const state = building ? "BUILDING" : options.failBuild ? "ERROR" : "READY";
      const prod = d.target === "production";
      return json(200, {
        id: d.id,
        url: d.url,
        readyState: state,
        target: d.target,
        alias: state === "READY" && prod ? [`${d.name}.vercel.app`, `${d.name}-baker.vercel.app`] : [],
        aliasAssigned: state === "READY" && prod ? Date.now() : null,
        errorMessage: state === "ERROR" ? "Command \"npm run build\" exited with 1" : null,
        projectId: findProject(String(d.body.project))?.id ?? d.body.project,
      });
    }
    m = p.match(/^\/v3\/deployments\/([^/]+)\/events$/);
    if (method === "GET" && m) {
      return json(200, [
        { type: "stdout", payload: { text: "Running \"npm run build\"" } },
        { type: "stderr", payload: { text: "\u001b[31mType error: Property 'x' does not exist\u001b[39m" } },
        ...(options.logLines ?? []).map((text) => ({ type: "stdout", payload: { text } })),
        { type: "stderr", text: "Error: Command \"npm run build\" exited with 1" },
      ]);
    }
    m = p.match(/^\/v10\/projects\/([^/]+)\/env$/);
    if (method === "GET" && m) {
      const project = findProject(decodeURIComponent(m[1]));
      if (!project) return error(404, "not_found", "Project not found");
      if (options.envListFails) return error(403, "forbidden", "Not allowed");
      return json(200, { envs: project.env.map((e, i) => ({ id: envId(i), key: e.key, type: e.type, target: e.target, value: e.type === "sensitive" ? "" : `enc:${Buffer.from(e.value).toString("base64")}`, decrypted: false })) });
    }
    m = p.match(/^\/v1\/projects\/([^/]+)\/env\/([^/]+)$/);
    if (method === "GET" && m) {
      const project = findProject(decodeURIComponent(m[1]));
      const index = project?.env.findIndex((_, i) => envId(i) === m![2]) ?? -1;
      if (!project || index < 0) return error(404, "not_found", "Environment variable not found");
      const e = project.env[index];
      return json(200, { id: m[2], key: e.key, type: e.type, target: e.target, value: e.type === "sensitive" ? "" : e.value, decrypted: e.type !== "sensitive" });
    }
    m = p.match(/^\/v10\/projects\/([^/]+)\/env$/);
    if (method === "POST" && m) {
      const project = projects.get(decodeURIComponent(m[1]));
      if (!project) return error(404, "not_found", "Project not found");
      for (const v of body as { key: string; value: string; type: string; target: string[] }[]) {
        project.env = project.env.filter((e) => e.key !== v.key);
        project.env.push(v);
      }
      return json(201, { created: body });
    }
    m = p.match(/^\/v10\/projects\/([^/]+)\/domains$/);
    if (method === "POST" && m) {
      const project = projects.get(decodeURIComponent(m[1]));
      const name = (body as { name: string }).name;
      if (!project) return error(404, "not_found", "Project not found");
      if (project.domains.includes(name)) return error(409, "domain_already_in_use", "Domain already in use");
      project.domains.push(name);
      const apexName = name.split(".").slice(-3).join(".").replace(/^www\./, "");
      return json(200, { name, apexName, verified: false, verification: [{ type: "TXT", domain: `_vercel.${apexName}`, value: "vc-domain-verify=abc", reason: "pending_domain_verification" }] });
    }
    m = p.match(/^\/v6\/domains\/([^/]+)\/config$/);
    if (method === "GET" && m) {
      return json(200, { misconfigured: true, recommendedIPv4: [{ rank: 2, value: ["1.2.3.4"] }, { rank: 1, value: ["216.198.79.1"] }], recommendedCNAME: [{ rank: 1, value: "abc123.vercel-dns-017.com." }] });
    }
    return error(404, "not_found", `No fake for ${method} ${p}`);
  };
  return { fetch: fetchImpl as typeof fetch, calls, stored, projects, deployments };
}

const noSleep = async () => {};
const enc = (s: string) => new TextEncoder().encode(s);

test("vercel: a wrong token gets a plain-English message", async () => {
  const fake = fakeVercel();
  const api = createVercelApi("wrong", null, { fetch: fake.fetch, sleep: noSleep });
  await assert.rejects(api.user(), (e: unknown) => e instanceof VercelError && e.status === 403 && /didn't accept the token/.test(e.message));
  const noTeam = async () => new Response(JSON.stringify({ error: { code: "forbidden", message: "You don't have access to this team" } }), { status: 403 });
  await assert.rejects(createVercelApi("x", "team_9", { fetch: noTeam as unknown as typeof fetch }).projects(), /refused this \(You don't have access to this team\)/);
  const fake401 = async () => new Response(JSON.stringify({ error: { code: "invalidToken", message: "The token is not valid" } }), { status: 401 });
  const api401 = createVercelApi("x", null, { fetch: fake401 as unknown as typeof fetch });
  await assert.rejects(api401.user(), /vercel\.com\/account\/tokens/);
  const offline = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(createVercelApi("x", null, { fetch: offline as unknown as typeof fetch }).user(), /Couldn't reach Vercel/);
});

test("vercel: account, teams and the team id on every call", async () => {
  const fake = fakeVercel();
  const api = createVercelApi("good-token", "team_1", { fetch: fake.fetch, sleep: noSleep });
  assert.equal((await api.user()).username, "baker");
  assert.deepEqual(await api.teams(), [{ id: "team_1", slug: "acme", name: "Acme Ltd" }]);
  await api.projects(5);
  const user = fake.calls.find((c) => c.path === "/v2/user");
  const list = fake.calls.find((c) => c.path === "/v10/projects");
  assert.equal(user?.query.get("teamId"), null, "the account itself isn't team-scoped");
  assert.equal(list?.query.get("teamId"), "team_1");
  assert.equal(list?.query.get("limit"), "5");
});

test("vercel: deploying a static site uploads each file once with its SHA-1 and creates the project", async () => {
  const fake = fakeVercel();
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  const files = withStaticConfig([
    { path: "index.html", bytes: enc("<h1>Hi</h1>") },
    { path: "about.html", bytes: enc("<h1>Hi</h1>") }, // same bytes: uploaded once
    { path: "img/logo.svg", bytes: enc("<svg/>") },
  ]);
  const run = await runDeployment(api, { project: "acme-bakery", files, production: true, framework: "static", pollMs: 0 });
  assert.equal(run.ready, true);
  assert.equal(run.url, "https://acme-bakery.vercel.app");
  assert.match(run.text, /Done: "acme-bakery" is on Vercel at https:\/\/acme-bakery\.vercel\.app/);
  assert.match(run.text, /vercel_add_domain/);

  const uploads = fake.calls.filter((c) => c.path === "/v2/files");
  assert.equal(uploads.length, 3, "index/about share one upload, plus logo and vercel.json");
  for (const u of uploads) {
    const bytes = u.body as Uint8Array;
    assert.equal(u.headers.get("x-now-digest"), createHash("sha1").update(bytes).digest("hex"));
    assert.equal(u.headers.get("x-now-size"), String(bytes.byteLength));
    assert.equal(u.headers.get("content-type"), "application/octet-stream");
  }
  const created = fake.calls.find((c) => c.path === "/v11/projects");
  assert.deepEqual(created?.body, { name: "acme-bakery", framework: null });
  const deploy = fake.calls.find((c) => c.path === "/v13/deployments");
  const body = deploy?.body as { name: string; project: string; target: string; files: { file: string }[]; projectSettings: unknown };
  assert.equal(deploy?.query.get("skipAutoDetectionConfirmation"), "1");
  assert.equal(body.project, "acme-bakery");
  assert.equal(body.target, "production");
  assert.deepEqual(body.projectSettings, { framework: null });
  assert.deepEqual(body.files.map((f) => f.file).sort(), ["about.html", "img/logo.svg", "index.html", "vercel.json"]);
  const config = JSON.parse(new TextDecoder().decode(files.find((f) => f.path === "vercel.json")!.bytes));
  assert.deepEqual(config, { cleanUrls: true, trailingSlash: false });

  // Deploying again: the project already exists, so it isn't created twice
  await runDeployment(api, { project: "acme-bakery", files, production: true, framework: "static", pollMs: 0 });
  assert.equal(fake.calls.filter((c) => c.path === "/v11/projects").length, 1);
});

test("vercel: files Vercel says are missing are uploaded again, and busy uploads are retried", async () => {
  const fake = fakeVercel({ forgetFirstUpload: true, flakyUploads: 2 });
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  const created = await api.deploy({ project: "retry-site", files: [{ path: "index.html", bytes: enc("hello") }], production: false, framework: "static" });
  assert.match(created.id, /^dpl_/);
  assert.equal(fake.calls.filter((c) => c.path === "/v13/deployments").length, 2, "first refused with missing_files, then accepted");
  assert.ok(fake.calls.filter((c) => c.path === "/v2/files").length >= 4, "2 busy answers + the forgotten upload + the re-upload");
});

test("vercel: a failed build reports Vercel's error and the end of the log, without colour codes", async () => {
  const fake = fakeVercel({ failBuild: true });
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  const run = await runDeployment(api, { project: "broken-app", files: [{ path: "package.json", bytes: enc("{}") }], production: true, framework: "auto", pollMs: 0 });
  assert.equal(run.ready, false);
  assert.equal(run.failed, true);
  assert.match(run.text, /build failed for "broken-app"/);
  assert.match(run.text, /npm run build" exited with 1/);
  assert.match(run.text, /Type error: Property 'x' does not exist/);
  assert.doesNotMatch(run.text, /\u001b/);
  // "auto": Vercel detects the framework itself
  assert.deepEqual(fake.calls.find((c) => c.path === "/v11/projects")?.body, { name: "broken-app" });
  assert.equal((fake.calls.find((c) => c.path === "/v13/deployments")?.body as { projectSettings?: unknown }).projectSettings, undefined);
});

test("vercel: the deploy card follows the deploy, from upload through the build log to the live link", async () => {
  const fake = fakeVercel({ buildingPolls: 3 });
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  const seen: DeployProgress[] = [];
  const run = await runDeployment(api, {
    project: "acme-bakery",
    files: [{ path: "index.html", bytes: enc("<h1>Hi</h1>") }],
    production: true,
    framework: "static",
    pollMs: 0,
    startedAt: 1000,
    onProgress: (p) => seen.push(p),
  });
  assert.equal(run.ready, true);
  const phases = seen.map((p) => p.phase);
  assert.equal(phases[0], "uploading");
  assert.ok(phases.includes("building"), `building is shown (${phases.join(", ")})`);
  assert.equal(phases.at(-1), "ready");
  const last = seen.at(-1)!;
  assert.equal(last.url, "https://acme-bakery.vercel.app");
  assert.equal(last.startedAt, 1000, "the timer runs from when the deploy started");
  assert.equal(last.files, 1);
  assert.ok(seen.some((p) => p.lines.length > 0), "the build log's latest lines are shown while it builds");
  assert.ok(seen.every((p, i) => i === 0 || p.updatedAt >= seen[i - 1].updatedAt));
});

test("vercel: the deploy card shows a failed build with Vercel's message and the end of the log", async () => {
  const fake = fakeVercel({ failBuild: true });
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  let last: DeployProgress | undefined;
  await runDeployment(api, { project: "broken-app", files: [{ path: "package.json", bytes: enc("{}") }], production: true, framework: "auto", pollMs: 0, onProgress: (p) => (last = p) });
  assert.equal(last?.phase, "failed");
  assert.ok(last?.lines.some((l) => /Type error/.test(l)));
  assert.ok(last?.lines.every((l) => !l.includes("\u001b")));
});

// A build can print the project's settings (a debug line, a framework dumping its config): what
// Baba shows in chat and what Claude reads must never include them
const leakyLog = ["Using database password Wq9!xLm2#pRt-shop", "Stripe key sk_live_abcdefghijklmnop loaded", "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"];

test("vercel: a failed build's log never shows the project's settings or anything shaped like a key", async () => {
  const fake = fakeVercel({ failBuild: true, logLines: leakyLog });
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  await api.ensureProject("leaky-app");
  await api.setEnv("leaky-app", [{ key: "DB_PASS", value: "Wq9!xLm2#pRt-shop" }]);
  let last: DeployProgress | undefined;
  const run = await runDeployment(api, { project: "leaky-app", files: [{ path: "package.json", bytes: enc("{}") }], production: true, framework: "auto", pollMs: 0, onProgress: (p) => (last = p) });
  assert.equal(run.failed, true);
  const shown = [run.text, ...(last?.lines ?? [])].join("\n");
  assert.doesNotMatch(shown, /Wq9!xLm2#pRt-shop/, "the setting's exact value is hidden");
  assert.doesNotMatch(shown, /sk_live_abcdefghijklmnop/);
  assert.doesNotMatch(shown, /wJalrXUtnFEMI/);
  assert.match(run.text, /Type error: Property 'x' does not exist/, "the useful part of the log is still there");
  assert.match(run.text, /Using database password \[hidden\]/);
});

test("vercel: the deploy card's live log lines hide the project's settings too", async () => {
  const fake = fakeVercel({ buildingPolls: 3, logLines: leakyLog });
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  await api.ensureProject("leaky-app");
  await api.setEnv("leaky-app", [{ key: "DB_PASS", value: "Wq9!xLm2#pRt-shop" }]);
  const seen: DeployProgress[] = [];
  await runDeployment(api, { project: "leaky-app", files: [{ path: "index.html", bytes: enc("x") }], production: true, framework: "static", pollMs: 0, onProgress: (p) => seen.push(p) });
  const lines = seen.flatMap((p) => p.lines);
  assert.ok(lines.some((l) => /Using database password/.test(l)), "the log was shown while building");
  assert.ok(lines.every((l) => !l.includes("Wq9!xLm2#pRt-shop") && !l.includes("sk_live_abcdefghijklmnop")));
  // The settings are looked up once per deployment, not on every check
  assert.equal(fake.calls.filter((c) => c.method === "GET" && /\/env$/.test(c.path)).length, 1);
});

test("vercel: a build log asked for by deployment id alone still hides the project's settings", async () => {
  const fake = fakeVercel({ failBuild: true, logLines: leakyLog });
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  await api.ensureProject("leaky-app");
  await api.setEnv("leaky-app", [{ key: "DB_PASS", value: "Wq9!xLm2#pRt-shop" }]);
  const created = await api.deploy({ project: "leaky-app", files: [{ path: "index.html", bytes: enc("x") }], production: true, framework: "static" });
  const log = await api.buildLog(created.id);
  assert.match(log, /Using database password \[hidden\]/);
  assert.doesNotMatch(log, /Wq9!xLm2#pRt-shop|sk_live_abcdefghijklmnop/);
});

test("vercel: if the settings can't be read, the log still comes back with key-shaped text hidden", async () => {
  const fake = fakeVercel({ failBuild: true, logLines: leakyLog, envListFails: true });
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  const run = await runDeployment(api, { project: "leaky-app", files: [{ path: "package.json", bytes: enc("{}") }], production: true, framework: "auto", pollMs: 0 });
  assert.match(run.text, /Type error: Property 'x' does not exist/);
  assert.doesNotMatch(run.text, /sk_live_abcdefghijklmnop|wJalrXUtnFEMI/);
});

test("vercel: a progress listener that throws never stops the deploy", async () => {
  const fake = fakeVercel();
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  const run = await runDeployment(api, {
    project: "acme",
    files: [{ path: "index.html", bytes: enc("x") }],
    production: true,
    framework: "static",
    pollMs: 0,
    onProgress: () => {
      throw new Error("card broke");
    },
  });
  assert.equal(run.ready, true);
});

test("vercel: deploy phases and card lines", () => {
  assert.equal(deployPhase({ readyState: "QUEUED" }), "queued");
  assert.equal(deployPhase({ readyState: "INITIALIZING" }), "queued");
  assert.equal(deployPhase({ readyState: "BUILDING" }), "building");
  assert.equal(deployPhase({ readyState: "READY", target: "production", aliasAssigned: false }), "finishing", "live once the address is assigned");
  assert.equal(deployPhase({ readyState: "READY", target: "production", aliasAssigned: true }), "ready");
  assert.equal(deployPhase({ readyState: "READY", target: null }), "ready");
  assert.equal(deployPhase({ readyState: "ERROR" }), "failed");
  assert.equal(deployPhase({ readyState: "CANCELED" }), "canceled");
  assert.deepEqual(cardLines("a\n\n  \nb  \nc\nd", 2), ["c", "d"]);
  assert.equal(cardLines("x".repeat(500))[0].length, 221);
});

test("vercel: a build that outlasts the wait says it's still building, with the deployment id", async () => {
  const fake = fakeVercel({ buildingPolls: 100 });
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  const run = await runDeployment(api, { project: "slow-app", files: [{ path: "index.html", bytes: enc("x") }], production: true, framework: "static", timeoutMs: 0, pollMs: 0 });
  assert.equal(run.ready, false);
  assert.equal(run.failed, false);
  assert.match(run.text, /still building "slow-app" \(deployment dpl_1\)/);
  assert.match(run.text, /vercel_deployment_status/);
});

test("vercel: a test (non-production) deploy uses its own address and says it's protected", async () => {
  const fake = fakeVercel();
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  const run = await runDeployment(api, { project: "acme", files: [{ path: "index.html", bytes: enc("x") }], production: false, framework: "static", pollMs: 0 });
  assert.equal(run.url, "https://acme-abc1.vercel.app");
  assert.match(run.text, /test address/);
  assert.equal((fake.calls.find((c) => c.path === "/v13/deployments")?.body as { target?: string }).target, undefined);
});

test("vercel: settings are saved encrypted for every environment, replacing old values", async () => {
  const fake = fakeVercel();
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  await api.ensureProject("shop");
  await api.setEnv("shop", [{ key: "STRIPE_SECRET_KEY", value: "sk_test_1" }]);
  await api.setEnv("shop", [{ key: "STRIPE_SECRET_KEY", value: "sk_test_2" }]);
  const call = fake.calls.filter((c) => c.path === "/v10/projects/shop/env").pop();
  assert.equal(call?.query.get("upsert"), "true");
  assert.deepEqual(fake.projects.get("shop")?.env, [{ key: "STRIPE_SECRET_KEY", value: "sk_test_2", type: "encrypted", target: ["production", "preview", "development"] }]);
});

test("vercel: adding a domain gives the exact DNS records to add", async () => {
  const fake = fakeVercel();
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  await api.ensureProject("acme");
  const apex = await api.addDomain("acme", "acme.co.uk");
  const apexText = await domainAddedText(api, "acme", "acme.co.uk", apex);
  assert.match(apexText, /Type A, name @, value 216\.198\.79\.1/, "the top-ranked address");
  assert.doesNotMatch(apexText, /1\.2\.3\.4/);
  assert.match(apexText, /Type TXT, name _vercel, value vc-domain-verify=abc/);
  assert.match(apexText, /add www\.acme\.co\.uk too/);

  const www = await api.addDomain("acme", "www.acme.co.uk");
  const wwwText = await domainAddedText(api, "acme", "www.acme.co.uk", www);
  assert.match(wwwText, /Type CNAME, name www, value abc123\.vercel-dns-017\.com(?!\.)/);
  assert.doesNotMatch(wwwText, /add www\./);

  await assert.rejects(api.addDomain("acme", "acme.co.uk"), (e: unknown) => e instanceof VercelError && e.status === 409);
  const check = await domainCheckText(api, "acme.co.uk", { apexName: "acme.co.uk", verified: true });
  assert.match(check, /isn't working yet/);
});

test("vercel: domains and project names are cleaned up", () => {
  assert.equal(cleanDomain(" https://WWW.Acme.co.uk/contact "), "www.acme.co.uk");
  assert.throws(() => cleanDomain("acme-bakery.vercel.app"), /domain the user owns/);
  assert.throws(() => cleanDomain("not a domain"), /domain the user owns/);
  assert.equal(projectName("Acme Bakery & Café!"), "acme-bakery-caf");
  assert.equal(projectName("--My__Site--"), "my__site");
  assert.throws(() => projectName("!!!"), /name with letters or numbers/);
  assert.equal(projectName("a".repeat(150)).length, 100);
});

test("vercel: the public address prefers the shortest vercel.app alias for production", () => {
  assert.equal(publicUrl({ id: "1", url: "x-abc.vercel.app", readyState: "READY", target: "production", alias: ["acme-team.vercel.app", "acme.vercel.app", "www.acme.co.uk"] }), "https://acme.vercel.app");
  assert.equal(publicUrl({ id: "1", url: "x-abc.vercel.app", readyState: "READY", target: null, alias: ["acme.vercel.app"] }), "https://x-abc.vercel.app");
  assert.equal(publicUrl({ id: "1", url: "x-abc.vercel.app", readyState: "READY", target: "production" }), "https://x-abc.vercel.app");
});

test("vercel: an app's source zip loses node_modules, build output and .env files, keeps .env.example", () => {
  const zip = zipSync({
    "acme-app/package.json": strToU8(JSON.stringify({ scripts: { build: "next build" }, dependencies: { next: "16.0.0", react: "19.0.0" } })),
    "acme-app/package-lock.json": strToU8("{}"),
    "acme-app/src/app/page.tsx": strToU8("export default function Page() { return null }"),
    "acme-app/.env.example": strToU8("STRIPE_SECRET_KEY="),
    "acme-app/.env.local": strToU8("STRIPE_SECRET_KEY=sk_live_real"),
    "acme-app/.env": strToU8("X=1"),
    "acme-app/node_modules/next/package.json": strToU8("{}"),
    "acme-app/.next/cache/x": strToU8("x"),
    "acme-app/.git/HEAD": strToU8("x"),
    "__MACOSX/acme-app/._page.tsx": strToU8("x"),
  });
  const read = readSourceZip(zip);
  assert.equal(read.framework, "nextjs");
  assert.deepEqual(read.files.map((f) => f.path).sort(), [".env.example", "package-lock.json", "package.json", "src/app/page.tsx"]);
  assert.deepEqual(read.skippedSecrets.sort(), ["acme-app/.env", "acme-app/.env.local"]);
  assert.ok(!read.files.some((f) => new TextDecoder().decode(f.bytes).includes("sk_live_real")));
});

test("vercel: other frameworks are detected by Vercel, and a missing build script or package.json is explained", () => {
  const vite = readSourceZip(zipSync({ "package.json": strToU8(JSON.stringify({ scripts: { build: "vite build" }, devDependencies: { vite: "6" } })), "index.html": strToU8("x") }));
  assert.equal(vite.framework, "auto");
  assert.throws(() => readSourceZip(zipSync({ "package.json": strToU8(JSON.stringify({ scripts: { dev: "next dev" } })) })), /no "build" script/);
  assert.throws(() => readSourceZip(zipSync({ "index.html": strToU8("x") })), /^Error: No package\.json/);
  assert.throws(() => readSourceZip(zipSync({ "package.json": strToU8("{oops") })), /isn't valid JSON/);
  assert.throws(() => readSourceZip(strToU8("not a zip")), /couldn't be opened/);
});

test("vercel: which paths are never uploaded", () => {
  for (const p of ["node_modules/a.js", "app/.next/x", ".env", ".env.production.local", "a/.vercel/project.json", ".DS_Store"]) assert.equal(skipSourcePath(p), true, p);
  for (const p of [".env.example", ".env.sample", "src/env.ts", "environment.md"]) assert.equal(skipSourcePath(p), false, p);
});

test("vercel: a site with its own vercel.json keeps it", () => {
  const own = [{ path: "vercel.json", bytes: enc('{"redirects":[]}') }];
  assert.equal(withStaticConfig(own), own);
});

test("vercel: the whole deploy works over real HTTP (headers, file bytes and JSON as sent on the wire)", async () => {
  const { createServer } = await import("node:http");
  const fake = fakeVercel();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const isFile = req.url?.startsWith("/v2/files");
    if (isFile) assert.equal(Number(req.headers["content-length"]), raw.byteLength, "Content-Length matches the file");
    const answer = await fake.fetch(`http://fake${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: raw.byteLength ? (isFile ? new Uint8Array(raw) : raw.toString("utf8")) : undefined,
    });
    res.writeHead(answer.status, { "Content-Type": "application/json" });
    res.end(await answer.text());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const api = createVercelApi("good-token", "team_1", { baseUrl: `http://127.0.0.1:${port}`, sleep: noSleep });
    const zip = zipSync({ "package.json": strToU8(JSON.stringify({ scripts: { build: "next build" }, dependencies: { next: "16" } })), "app/page.tsx": strToU8("x"), "public/logo.png": new Uint8Array(4096).fill(9) });
    const read = readSourceZip(zip);
    const run = await runDeployment(api, { project: "wire-app", files: read.files, production: true, framework: read.framework, pollMs: 0 });
    assert.equal(run.ready, true, run.text);
    assert.equal(run.url, "https://wire-app.vercel.app");
    assert.equal(fake.stored.size, 3);
    assert.deepEqual(fake.projects.get("wire-app")?.framework, "nextjs");
    assert.ok(fake.calls.every((c) => c.path === "/v2/user" || c.path === "/v2/teams" || c.query.get("teamId") === "team_1"));
  } finally {
    server.close();
  }
});

test("vercel: the settings box treats everything as secret unless it's clearly public, and never pre-fills a secret", () => {
  const ok = vercelEnvRequest({
    project_name: "Acme Shop",
    variables: [
      { key: "STRIPE_SECRET_KEY", description: "Stripe → Developers → API keys", value: "sk_live_should_not_show" },
      { key: "NEXT_PUBLIC_SITE_URL", description: "The site's address", secret: false, value: "https://acme-shop.vercel.app" },
      { key: "NEXT_PUBLIC_SUPABASE_URL", description: "Supabase project URL" },
      { key: "RESEND_FROM", description: "Sender address", secret: false },
      { key: "STRIPE_SECRET_KEY", description: "duplicate" },
    ],
  });
  assert.ok(!("error" in ok));
  assert.equal(ok.project, "acme-shop");
  assert.deepEqual(ok.variables, [
    { key: "STRIPE_SECRET_KEY", description: "Stripe → Developers → API keys", secret: true },
    { key: "NEXT_PUBLIC_SITE_URL", description: "The site's address", secret: false, value: "https://acme-shop.vercel.app" },
    { key: "NEXT_PUBLIC_SUPABASE_URL", description: "Supabase project URL", secret: false },
    { key: "RESEND_FROM", description: "Sender address", secret: false },
  ]);
  assert.match((vercelEnvRequest({ project_name: "x", variables: [{ key: "BAD KEY" }] }) as { error: string }).error, /isn't a valid setting name/);
  assert.match((vercelEnvRequest({ project_name: "x", variables: [] }) as { error: string }).error, /List the settings/);
  assert.match((vercelEnvRequest({ project_name: "!!", variables: [{ key: "A" }] }) as { error: string }).error, /name with letters/);
});

test("vercel: a website's addresses on Vercel, for sending form visitors back", () => {
  const deployments = [
    { siteId: "site-1", url: "https://acme.vercel.app", origins: ["https://acme.vercel.app", "https://www.acme.com/", "https://acme-team.vercel.app/about"] },
    { siteId: "site-1", url: "https://acme-abc123.vercel.app" }, // an older record without saved addresses
    { siteId: "site-2", url: "https://other.vercel.app", origins: ["https://other.com"] },
    { url: "https://some-app.vercel.app" }, // an app, not a Baba website
    { siteId: "site-1", url: "not an address", origins: ["http://insecure.example", "javascript:alert(1)"] },
  ];
  assert.deepEqual(vercelSiteOrigins(deployments, "site-1"), ["https://acme.vercel.app", "https://www.acme.com", "https://acme-team.vercel.app", "https://acme-abc123.vercel.app"]);
  assert.deepEqual(vercelSiteOrigins(deployments, "site-2"), ["https://other.vercel.app", "https://other.com"]);
  assert.deepEqual(vercelSiteOrigins(deployments, "site-3"), []);
  assert.deepEqual(vercelSiteOrigins(undefined, "site-1"), []);
});

test("vercel: routing rules are read, added at the top for one domain, removed and made live", async () => {
  const calls: { method: string; path: string; query: URLSearchParams; body: unknown }[] = [];
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    calls.push({ method, path: url.pathname, query: url.searchParams, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
    if (method === "GET") {
      return json({
        routes: [{ id: "r1", name: "old", enabled: true, rawSrc: "/blog/:path*", rawDest: "https://blog.example.net/:path*", route: { src: "^/blog(?:/(.*))?$", has: [{ type: "host", value: "6WIX.com" }] } }],
        version: { id: "v1", isLive: true, isStaging: false },
      });
    }
    if (method === "POST" && url.pathname.endsWith("/routes")) return json({ route: { id: "r2", name: "x" }, version: { id: "v2", isStaging: true } });
    if (method === "DELETE") return json({ deletedCount: 1, version: { id: "v3" } });
    return json({ version: { id: "v3", isLive: true } });
  };
  const api = createVercelApi("good-token", "team_1", { fetch: fetchImpl as typeof fetch });

  const listed = await api.projectRoutes("prj_host");
  assert.deepEqual(listed, { routes: [{ id: "r1", name: "old", enabled: true, src: "/blog/:path*", dest: "https://blog.example.net/:path*", hosts: ["6wix.com"] }], versionId: "v1", unpublished: false });

  const [rule] = pathRewrites("6wix.com", "/bb", "bean.vercel.app");
  assert.deepEqual(await api.addProjectRewrite("prj_host", rule), { id: "r2", versionId: "v2" });
  const add = calls[1];
  assert.equal(add.path, "/v1/projects/prj_host/routes");
  assert.equal(add.query.get("teamId"), "team_1");
  assert.deepEqual(add.body, {
    route: {
      name: "baba-path 6wix.com/bb",
      description: "Added by Baba: shows the website from bean.vercel.app at 6wix.com/bb",
      enabled: true,
      srcSyntax: "path-to-regexp",
      route: { src: "/bb", dest: "https://bean.vercel.app/bb", has: [{ type: "host", value: "6wix.com" }] },
    },
    position: { placement: "start" },
  });

  assert.deepEqual(await api.deleteProjectRoutes("prj_host", ["r2"]), { deleted: 1, versionId: "v3" });
  assert.deepEqual(calls[2].body, { routeIds: ["r2"] });
  await api.routeVersion("prj_host", "v3", "promote");
  assert.equal(calls[3].path, "/v1/projects/prj_host/routes/versions");
  assert.deepEqual(calls[3].body, { id: "v3", action: "promote" });
});

test("vercel: a path's rules, the rules in its way, and the project serving a domain", () => {
  assert.deepEqual(
    pathRewrites("6wix.com", "/bb", "bean.vercel.app").map((r) => [r.src, r.dest, r.host]),
    [
      ["/bb", "https://bean.vercel.app/bb", "6wix.com"],
      ["/bb/:path*", "https://bean.vercel.app/bb/:path*", "6wix.com"],
    ],
  );
  const rule = (id: string, src: string, hosts: string[] = [], name = id, enabled = true) => ({ id, name, enabled, src, dest: null, hosts });
  const routes = [
    rule("mine", "/bb/:path*", ["6wix.com"], pathRuleName("6wix.com", "/bb")),
    rule("same", "/bb"),
    rule("under", "/bb/:slug", ["6wix.com"]),
    rule("regex", "^/bb(?:/(.*))?$"),
    rule("other-host", "/bb", ["shop.example.com"]),
    rule("longer-name", "/bbx"),
    rule("off", "/bb", [], "off", false),
    rule("elsewhere", "/blog/:path*"),
  ];
  // Baba's own rule for this path, other domains, /bbx and switched-off rules aren't in the way
  assert.deepEqual(pathRuleClashes(routes, "6wix.com", "/bb").map((r) => r.id), ["same", "under", "regex"]);

  const projects = [
    { name: "bean", productionDomains: ["bean.vercel.app"] },
    { name: "main", productionDomains: ["main.vercel.app", "6wix.com", "www.6wix.com"] },
  ];
  assert.equal(projectForDomain(projects, "6wix.com")?.name, "main");
  assert.equal(projectForDomain(projects, "shop.6wix.com"), null);
});

test("vercel: a project connected to a GitHub repository deploys a branch from it", async () => {
  const fake = fakeVercel();
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  await api.createGitProject("bakery-site", "annsbakery/website", null);
  const made = fake.calls.find((c) => c.method === "POST" && c.path === "/v11/projects")!;
  assert.deepEqual(made.body, { name: "bakery-site", gitRepository: { type: "github", repo: "annsbakery/website" }, framework: null });
  assert.deepEqual((await api.project("bakery-site"))?.link, { type: "github", org: "annsbakery", repo: "website" });

  const created = await api.deployFromGitHub({ project: "bakery-site", org: "annsbakery", repo: "website", ref: "main", production: true, meta: { source: "baba" } });
  const sent = fake.calls.find((c) => c.method === "POST" && c.path === "/v13/deployments")!;
  assert.deepEqual(sent.body, { name: "bakery-site", project: "bakery-site", gitSource: { type: "github", org: "annsbakery", repo: "website", ref: "main" }, target: "production", meta: { source: "baba" } });
  const run = await runDeployment(api, { project: "bakery-site", files: [], production: true, framework: "static", created, pollMs: 1 });
  assert.equal(run.ready, true);
  assert.equal(run.url, "https://bakery-site.vercel.app");
  // Nothing was uploaded: Vercel fetched the code from GitHub itself
  assert.equal(fake.calls.filter((c) => c.path === "/v2/files").length, 0);

  // A test deploy has no target
  await api.deployFromGitHub({ project: "bakery-site", org: "annsbakery", repo: "website", ref: "dev", production: false });
  assert.equal((fake.calls.filter((c) => c.method === "POST" && c.path === "/v13/deployments")[1].body as { target?: string }).target, undefined);
});

test("vercel: an existing project is connected to a repository; without Vercel's GitHub app it's refused plainly", async () => {
  const fake = fakeVercel();
  const api = createVercelApi("good-token", null, { fetch: fake.fetch, sleep: noSleep });
  await api.createProject("shop", null);
  await api.linkGitHub("shop", "annsbakery/shop");
  assert.deepEqual(fake.calls.at(-1)!.body, { type: "github", repo: "annsbakery/shop" });
  assert.equal(fake.calls.at(-1)!.path, "/v9/projects/shop/link");
  assert.equal((await api.project("shop"))?.link?.repo, "shop");

  const blocked = fakeVercel({ noGitAccess: true });
  const api2 = createVercelApi("good-token", null, { fetch: blocked.fetch, sleep: noSleep });
  await assert.rejects(api2.createGitProject("x", "a/b"), (e: unknown) => e instanceof VercelError && e.status === 400 && /GitHub integration/.test(e.message));
  // A deploy from a repository the project isn't connected to is refused too
  await api2.createProject("y", null);
  await assert.rejects(api2.deployFromGitHub({ project: "y", org: "a", repo: "b", ref: "main", production: true }), (e: unknown) => e instanceof VercelError && e.status === 400);
});
