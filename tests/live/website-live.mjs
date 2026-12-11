/**
 * npm run test:website-live: the real website with real Claude (costs real money, a few cents).
 * Needs a Claude API key in BABA_TEST_CLAUDE_KEY or ANTHROPIC_API_KEY, and Chromium for Playwright.
 *
 *   1. makes the TEST team (as npm run test:team-live does): TEST copies of every specialist and
 *      "TEST toolkit – Baba", all on Claude Haiku 5.5 at low effort, never the agents in baba.lock.json;
 *   2. starts the stand-in database (tests/fixtures/mock-supabase, made-up data, writes kept in memory);
 *   3. builds the app pointed at it and starts it on port 3300 as TEST Baba. The app process gets the
 *      key and only what it needs from this machine (PATH, HOME, proxy and certificate settings), so
 *      no other secret reaches it. Variables in .env.local that aren't set here still apply (Next.js
 *      reads that file), so keep real third-party keys out of it on a test machine;
 *   4. runs the smoke test (npm run smoke's steps: a reply, a file download, an approval, a model
 *      switch, a reload) on Haiku 5.5 · Low, switching to Haiku 5.5 · Medium part-way;
 *   5. stops the app and the stand-in database and removes the TEST team, then checks for leftovers.
 * Writes website-live-report.md (and the build and app logs) in $BABA_CHECKS_DIR
 * (default /tmp/baba-work/checks/). Behind a proxy, run it with NODE_USE_ENV_PROXY=1 (and
 * NODE_EXTRA_CA_CERTS when the proxy has its own certificate) so the app can reach Claude.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { smoke as realSmoke } from "../smoke/smoke.mjs";
import { createTestTeam } from "./team-live.mjs";
import { assertCheapModels, cleanup, leftovers, liveApiKey } from "./toolkit-live.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MOCK = fileURLToPath(new URL("../fixtures/mock-supabase/server.cjs", import.meta.url));
const LOCK_NAME = "website-live-lock.json";
const REPORT_NAME = "website-live-report.md";
const SECOND_MODEL = { model: "Haiku 5.5", effort: "Medium" };

/** What the app, the build and the stand-in database may take from this machine's settings. */
const KEEP = /^(PATH|HOME|USER|LANG|LC_ALL|TMPDIR|TERM|SHELL|NODE_EXTRA_CA_CERTS|NODE_USE_ENV_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy|ALL_PROXY|all_proxy|PLAYWRIGHT_BROWSERS_PATH)$/;
const machine = (base) => Object.fromEntries(Object.entries(base).filter(([name, value]) => KEEP.test(name) && value !== undefined));

/** Settings for `next build`: the stand-in database's address is built into the pages. No key. */
export function buildEnv({ base, mockUrl, siteUrl }) {
  return {
    ...machine(base),
    NEXT_PUBLIC_SUPABASE_URL: mockUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_mock",
    NEXT_PUBLIC_SITE_URL: siteUrl,
    BABA_PROFILE: "test",
    NEXT_TELEMETRY_DISABLED: "1",
  };
}

/** Settings for the running app: the stand-in database, real Claude with the key, and TEST Baba. */
export function appEnv({ base, apiKey, babaId, environmentId, mockUrl, siteUrl }) {
  return {
    ...buildEnv({ base, mockUrl, siteUrl }),
    SUPABASE_SECRET_KEY: "sb_secret_mock",
    ANTHROPIC_API_KEY: apiKey,
    BABA_AGENT_ID: babaId,
    BABA_ENVIRONMENT_ID: environmentId,
    BABA_ALLOW_PUBLIC: "true", // a production build keeps Baba off without it
  };
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Starting and stopping the stand-in database and the app for real (the unit tests pass pretend ones). */
export function realProcesses(checksDir) {
  const log = (name) => openSync(join(checksDir, name), "w");
  const stopGroup = (child) => async () => {
    try {
      process.kill(-child.pid, "SIGTERM"); // next start runs a server process of its own
    } catch {
      child.kill("SIGTERM");
    }
    await wait(500);
  };
  return {
    async startMock(port) {
      const child = spawn(process.execPath, [MOCK], { env: { ...machine(process.env), MOCK_PORT: String(port), STORE: "1" }, stdio: ["ignore", "pipe", "pipe"], detached: true });
      await new Promise((ready, fail) => {
        const timer = setTimeout(() => fail(new Error(`the stand-in database didn't start on port ${port}`)), 15_000);
        child.stdout.on("data", (chunk) => String(chunk).includes("mock supabase on") && (clearTimeout(timer), ready()));
        child.on("exit", (code) => (clearTimeout(timer), fail(new Error(`the stand-in database stopped (exit ${code}); is port ${port} free?`))));
      });
      return { stop: stopGroup(child) };
    },
    async build(env) {
      const out = log("website-build.log");
      const code = await new Promise((done) => spawn("npx", ["next", "build"], { cwd: ROOT, env, stdio: ["ignore", out, out] }).on("exit", done));
      closeSync(out);
      if (code !== 0) throw new Error(`the build failed (exit ${code}): see ${join(checksDir, "website-build.log")}`);
    },
    async startApp(port, env) {
      const out = log("website-app.log");
      const child = spawn("npx", ["next", "start", "-p", String(port)], { cwd: ROOT, env, stdio: ["ignore", out, out], detached: true });
      const stop = stopGroup(child);
      for (let i = 0; i < 90; i++) {
        const up = await fetch(`http://localhost:${port}/sign-in`).then((r) => r.ok, () => false);
        if (up) return { stop };
        await wait(1000);
      }
      await stop();
      throw new Error(`the app didn't answer on port ${port} within 90s: see ${join(checksDir, "website-app.log")}`);
    },
    /** A signed-in session for the stand-in database's made-up user, as the auth cookie's value. */
    async cookie(mockUrl) {
      const response = await fetch(`${mockUrl}/auth/v1/token?grant_type=password`, { method: "POST", headers: { "content-type": "application/json", apikey: "sb_publishable_mock" }, body: "{}" });
      return `base64-${Buffer.from(JSON.stringify(await response.json())).toString("base64url")}`;
    },
    async health(siteUrl) {
      const response = await fetch(`${siteUrl}/api/health`);
      return { status: response.status, body: (await response.text()).slice(0, 300) };
    },
  };
}

function reportMarkdown({ smoke, error, health, left, listed }) {
  const pass = Boolean(smoke?.ok) && !error && !left.length && !listed.length;
  const lines = ["# Website live test: the real app, real Claude (TEST team, Haiku only)", "", `Result: ${pass ? "PASS" : "FAIL"}`, ""];
  if (error) lines.push(`Stopped early: ${error}`, "");
  if (health) lines.push(`Health check: ${health.status} ${health.body}`, "");
  if (smoke) {
    lines.push("Smoke test steps:", "", ...smoke.steps.map((s) => `- ${s.ok ? "✓" : "✗"} ${s.name} (${s.seconds}s)${s.detail ? `: ${s.detail}` : ""}`), "");
    lines.push(`Cost shown in the app: ${smoke.cost ?? "not shown"}`, "");
  }
  if (left.length || listed.length) lines.push(`LEFT BEHIND (remove by hand): ${[...left, ...listed].join("; ")}`, "");
  return lines.join("\n");
}

/** The whole run. Everything it creates or starts is removed or stopped again, whatever happens. */
export async function runWebsiteLive({ client, team, checksDir, apiKey, processes = realProcesses(checksDir), smoke = realSmoke, log = console.log, mockPort = 54399, appPort = 3300 }) {
  assertCheapModels(team);
  mkdirSync(checksDir, { recursive: true });
  const lockFile = resolve(checksDir, LOCK_NAME);
  if (lockFile === resolve("baba.lock.json")) throw new Error("the test lock must never be baba.lock.json");
  const lock = existsSync(lockFile) ? JSON.parse(readFileSync(lockFile, "utf8")) : { agents: {} };
  lock.agents ??= {};
  const save = () => writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  const mockUrl = `http://127.0.0.1:${mockPort}`;
  const siteUrl = `http://localhost:${appPort}`;
  let mock = null;
  let app = null;
  let result = null;
  let error = null;
  let health = null;
  let left = [];
  try {
    if (lock.toolkit || lock.environmentId || Object.keys(lock.agents).length) {
      log("Removing TEST items left by an earlier run…");
      const stuck = await cleanup(client, lock, save, log);
      if (stuck.length) throw new Error(`couldn't remove what an earlier run left: ${stuck.join("; ")}`);
    }
    log("Making the TEST team…");
    const babaId = await createTestTeam(client, team, lock, save, log);
    const real = existsSync("baba.lock.json") ? Object.values(JSON.parse(readFileSync("baba.lock.json", "utf8")).agents ?? {}).map((a) => a.id) : [];
    if (real.includes(babaId)) throw new Error("TEST Baba has a real agent's id: stopping");
    log("Starting the stand-in database…");
    mock = await processes.startMock(mockPort);
    log("Building the app (a few minutes)…");
    await processes.build(buildEnv({ base: process.env, mockUrl, siteUrl }));
    log(`Starting the app on ${siteUrl} as TEST Baba…`);
    app = await processes.startApp(appPort, appEnv({ base: process.env, apiKey, babaId, environmentId: lock.environmentId, mockUrl, siteUrl }));
    health = await processes.health(siteUrl).catch((e) => ({ status: 0, body: e instanceof Error ? e.message : String(e) }));
    const cookie = await processes.cookie(mockUrl);
    result = await smoke({
      baseUrl: siteUrl,
      signedIn: true,
      checkHealth: false,
      secondModel: SECOND_MODEL,
      setupContext: async (context) => context.addCookies([{ name: "sb-127-auth-token", value: cookie, url: siteUrl }]),
      log,
    });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    log(`Stopped: ${error}`);
  } finally {
    // The app first, so nothing starts on agents that are being archived
    if (app) await app.stop().catch(() => {});
    if (mock) await mock.stop().catch(() => {});
    left = await cleanup(client, lock, save, log);
    if (!left.length) rmSync(lockFile, { force: true });
    else log(`${LOCK_NAME} kept at ${lockFile} with the ids above; the next run removes them first.`);
  }
  const listed = await leftovers(client);
  writeFileSync(join(checksDir, REPORT_NAME), reportMarkdown({ smoke: result, error, health, left, listed }));
  return { pass: Boolean(result?.ok) && !error && !left.length && !listed.length, smoke: result, error, health, left, listed };
}

async function main() {
  const apiKey = liveApiKey(process.env);
  if (!apiKey) {
    console.log("No Claude API key: this test runs the app with real Claude and needs one in BABA_TEST_CLAUDE_KEY (or ANTHROPIC_API_KEY).");
    process.exitCode = 1;
    return;
  }
  process.env.BABA_PROFILE = "test"; // before team.mjs is loaded: every agent on Haiku 5.5, low effort
  const team = await import("../../baba/team.mjs");
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const checksDir = process.env.BABA_CHECKS_DIR || "/tmp/baba-work/checks/";
  const result = await runWebsiteLive({ client: new Anthropic({ apiKey }), team, checksDir, apiKey });
  console.log(`\nReport: ${join(checksDir, REPORT_NAME)}`);
  if (result.left.length || result.listed.length) console.log(`LEFT BEHIND (remove by hand): ${[...result.left, ...result.listed].join("; ")}`);
  console.log(result.pass ? "PASS: the real app worked end to end with real Claude, and nothing was left behind." : "FAIL: see the report.");
  if (!result.pass) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.log(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
