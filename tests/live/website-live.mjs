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
 *   5. asks for each of Baba's own tools that work without outside accounts (TOOL_CHECKS) in a chat
 *      of its own on Haiku 5.5 · Low, through the app's chat API: Baba must use the tool, the app
 *      must answer it without an error and show its box, and the chat must finish. A tool that
 *      changes something stops at its approval card, which the test turns down. Each chat is capped
 *      at $0.50 (the stand-in workspace's cap) and no new chat starts once the run has cost $5.
 *      `--only id,id` runs just those checks;
 *   6. stops the app, archives every session the app made on TEST Baba, stops the stand-in database
 *      and removes the TEST team, then checks for leftovers.
 * Writes website-live-report.md (and the build and app logs) in $BABA_CHECKS_DIR
 * (default /tmp/baba-work/checks/). Behind a proxy, run it with NODE_USE_ENV_PROXY=1 (and
 * NODE_EXTRA_CA_CERTS when the proxy has its own certificate) so the app can reach Claude.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { smoke as realSmoke } from "../smoke/smoke.mjs";
import { createTestTeam } from "./team-live.mjs";
import { SESSION_BUDGET_USD, SESSION_TIMEOUT_MS, TOTAL_BUDGET_USD, assertCheapModels, cleanup, leftovers, liveApiKey } from "./toolkit-live.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MOCK = fileURLToPath(new URL("../fixtures/mock-supabase/server.cjs", import.meta.url));
const LOCK_NAME = "website-live-lock.json";
const REPORT_NAME = "website-live-report.md";
const SECOND_MODEL = { model: "Haiku 5.5", effort: "Medium" };
const HAIKU_LOW = { model: "claude-haiku-5-5", effort: "low" };

/**
 * Baba's own tools, one chat each: only those that work without the customer's outside accounts
 * (the app's settings and lists, memory, notifications, choices, and the secure boxes for
 * connecting a service). `tools`: Baba must use one of them. `card`: the box the chat must show.
 * `approval`: the tool stops at its approval card (turned down by the test).
 */
export const TOOL_CHECKS = [
  { id: "overview", text: "Give me a quick overview of this workspace from the app: how many workflows, tasks and team members does it have?", tools: ["app_get_overview", "app_list_workflows", "app_list_tasks", "app_list_team"] },
  { id: "profile", text: "What name and job title do you have for me in my profile?", tools: ["app_get_profile"] },
  { id: "memory_save", text: "Please remember this for future chats: our brand colour is teal, #0F766E.", tools: ["memory_save"] },
  // Memory and custom agents are in the chat's opening text, so these ask for a fresh look with the tool
  { id: "memory_list", text: "Please use memory_list to check what's saved in this workspace's memory now (it may have changed since this chat started), and list it.", tools: ["memory_list"] },
  { id: "notify_me", text: "Send me a notification that says: TEST ping from the live check.", tools: ["notify_me"] },
  { id: "show_choices", text: "Write three short taglines for a café called Bean There and show them side by side so I can pick one. Words only, no files.", tools: ["show_choices"], card: ["choices"] },
  { id: "list_connections", text: "Which services are connected to this workspace right now?", tools: ["list_connections"] },
  { id: "request_api_key", text: "I'd like you to use the Pipedrive API (api.pipedrive.com). Please ask me for the API key.", tools: ["request_api_key"], card: ["key_request"] },
  { id: "slack", text: "Connect our Slack workspace, please.", tools: ["request_connection"], card: ["oauth_app_request", "connect_request"] },
  { id: "cloudflare", text: "Connect my Cloudflare account, please.", tools: ["cloudflare_connect"], card: ["cloudflare_request"] },
  // The stand-in workspace already has Vercel connected: a different account shows the box again
  { id: "vercel", text: "The Vercel account connected here is the wrong one. Please connect a different Vercel account.", tools: ["vercel_connect"], card: ["vercel_request"] },
  { id: "heyreach", text: "Connect my HeyReach account, please.", tools: ["heyreach_connect"], card: ["heyreach_request"] },
  { id: "hostinger", text: "Connect my Hostinger account, please.", tools: ["hostinger_connect"], card: ["hostinger_request"] },
  { id: "whatsapp", text: "Connect our WhatsApp Business number, please.", tools: ["whatsapp_connect"], card: ["whatsapp_request"] },
  { id: "site_list", text: "List the websites this workspace has.", tools: ["site_list"] },
  { id: "custom_agents", text: "Please use list_custom_agents to check which custom agents this workspace has now, and list them.", tools: ["list_custom_agents"] },
  { id: "knowledge_search", text: "Search our knowledge base for our refund policy and tell me what it says.", tools: ["knowledge_search"] },
  { id: "search_web", text: "Please search the web yourself (one search is enough): what is the UK's standard VAT rate? Give the rate and the GOV.UK page it comes from.", tools: ["search_web"] },
  { id: "workflow", text: 'Create a workflow called "TEST weekly summary" that runs every Monday at 9am and asks you for a short summary of last week\'s tasks.', tools: ["app_create_workflow"], approval: "app_create_workflow" },
];

const resultText = (event) =>
  (Array.isArray(event.content) ? event.content : [])
    .map((block) => block?.text ?? "")
    .join(" ")
    .slice(0, 300);

/**
 * One tool check's verdict, from what the app streamed (`stream`) and what Claude's record of the
 * session shows (`session`): which tools Baba used and how the app answered each.
 */
export function analyseToolCheck(check, { stream, session }) {
  const uses = session.filter((e) => e.type === "agent.custom_tool_use");
  const answers = new Map(session.filter((e) => e.type === "user.custom_tool_result").map((e) => [e.custom_tool_use_id, e]));
  const problems = [];
  const notes = [];
  const mine = uses.filter((u) => check.tools.includes(u.name));
  if (!mine.length) problems.push(`Baba didn't use ${check.tools.join(" or ")}`);
  for (const use of uses) {
    const answer = answers.get(use.id);
    if (!mine.includes(use)) {
      // Another tool on the way: an error answer is noted (e.g. "Vercel isn't connected" is fine)
      if (answer?.is_error) notes.push(`${use.name} answered with an error: ${resultText(answer)}`);
    } else if (answer?.is_error) problems.push(`the app answered ${use.name} with an error: ${resultText(answer)}`);
    else if (!answer && use.name !== check.approval) problems.push(`the app never answered ${use.name}`);
  }
  if (check.card && !stream.some((e) => check.card.includes(e.type))) problems.push(`no ${check.card.join(" or ")} box was shown in the chat`);
  // The card's toolName is the step's friendly label ("Creating a workflow"), so it's matched to
  // Baba's call of the tool by the call's id
  const waiting = new Set(uses.filter((u) => u.name === check.approval).map((u) => u.id));
  if (check.approval && !stream.some((e) => e.type === "approval" && waiting.has(e.toolUseId))) problems.push(`no approval card for ${check.approval}`);
  for (const e of stream.filter((e) => e.type === "error")) problems.push(`error in the chat: ${e.message}`);
  const done = stream.findLast((e) => e.type === "done");
  const expected = check.approval ? "needs_approval" : "end_turn";
  if (!done) problems.push("the chat ended without finishing");
  else if (done.reason !== expected) problems.push(`the chat ended with "${done.reason}" (expected "${expected}")`);
  const reply = stream.findLast((e) => e.type === "message")?.text ?? "";
  return { id: check.id, pass: problems.length === 0, called: uses.map((u) => u.name), problems, notes, reply: reply.slice(0, 300) };
}

/** Archives every session the app made on TEST Baba (they cost nothing once idle), adding up their cost. */
async function archiveAppSessions(client, babaId, known, log) {
  const ids = new Set(known);
  try {
    for await (const session of client.beta.sessions.list({ agent_id: babaId })) ids.add(session.id);
  } catch (e) {
    log(`Couldn't list TEST Baba's sessions: ${e instanceof Error ? e.message : String(e)}`);
  }
  let costUsd = 0;
  const left = [];
  for (const id of ids) {
    try {
      const amount = (await client.beta.sessions.retrieve(id))?.usage?.list_cost?.amount;
      if (amount !== undefined && amount !== null) costUsd += Number(amount) / 100;
    } catch {
      // The cost is for the report only
    }
    try {
      await client.beta.sessions.archive(id);
    } catch {
      try {
        // Still running (e.g. carrying on after a turned-down approval): stop it, then archive
        await client.beta.sessions.events.send(id, { events: [{ type: "user.interrupt" }] });
        await wait(5000);
        await client.beta.sessions.archive(id);
      } catch (e) {
        left.push(`session ${id}`);
        log(`Couldn't archive the session ${id}: archive it by hand (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  }
  return { costUsd, left, count: ids.size };
}

const dollars = (text) => {
  const match = /\$\s*([\d.]+)/.exec(text ?? "");
  return match ? Number(match[1]) : 0;
};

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
    /** `taskCapUsd`: the workspace's spending cap per chat (the app starts each chat's Claude session with it). */
    async startMock(port, { taskCapUsd }) {
      const env = { ...machine(process.env), MOCK_PORT: String(port), STORE: "1", MOCK_TASK_CAP_USD: String(taskCapUsd) };
      const child = spawn(process.execPath, [MOCK], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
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
    /**
     * One message in a new chat through the app's chat API, as the browser sends it: the chat's row
     * is made in the stand-in database first, in the workspace the app picks for this person (their
     * oldest membership, also sent as its cookie). Returns what the app streamed back.
     */
    async chat({ siteUrl, mockUrl, cookie, text, model, timeoutMs }) {
      const session = JSON.parse(Buffer.from(cookie.slice("base64-".length), "base64url").toString("utf8"));
      const userId = session.user.id;
      const db = { apikey: "sb_publishable_mock", authorization: `Bearer ${session.access_token}`, "content-type": "application/json" };
      const members = await (await fetch(`${mockUrl}/rest/v1/workspace_members?select=*&user_id=eq.${userId}`, { headers: db })).json();
      const workspaceId = members
        .filter((m) => m.user_id === userId)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0]?.workspace_id;
      if (!workspaceId) throw new Error("the stand-in user has no workspace");
      const conversationId = randomUUID();
      const made = await fetch(`${mockUrl}/rest/v1/conversations`, {
        method: "POST",
        headers: { ...db, prefer: "return=minimal" },
        body: JSON.stringify({ id: conversationId, workspace_id: workspaceId, created_by: userId, title: text.slice(0, 60) }),
      });
      if (!made.ok) throw new Error(`couldn't make the chat in the stand-in database (${made.status})`);
      const response = await fetch(`${siteUrl}/api/baba/chat`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: siteUrl, cookie: `sb-127-auth-token=${cookie}; baba_ws=${workspaceId}` },
        body: JSON.stringify({ conversationId, text, model }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok || !response.body) throw new Error(`the app answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
      const events = [];
      let sessionId = null;
      let buffer = "";
      const decoder = new TextDecoder();
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          if (event.type === "ping") continue;
          if (event.type === "session") sessionId = event.sessionId;
          events.push(event);
        }
      }
      return { conversationId, sessionId, events, workspaceId };
    },
    /** The answer to an approval card, as the card's buttons send it. */
    async decide({ siteUrl, cookie, workspaceId, conversationId, toolUseId, allow }) {
      const response = await fetch(`${siteUrl}/api/baba/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: siteUrl, cookie: `sb-127-auth-token=${cookie}; baba_ws=${workspaceId}` },
        body: JSON.stringify({ conversationId, toolUseId, allow }),
      });
      if (!response.ok) throw new Error(`the app answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    },
  };
}

const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\s+/g, " ");

function reportMarkdown({ pass, smoke, tools, skipped, chatsCost, error, health, left, listed }) {
  const lines = ["# Website live test: the real app, real Claude (TEST team, Haiku only)", "", `Result: ${pass ? "PASS" : "FAIL"}`, ""];
  if (error) lines.push(`Stopped early: ${error}`, "");
  if (health) lines.push(`Health check: ${health.status} ${health.body}`, "");
  if (smoke) {
    lines.push("Smoke test steps:", "", ...smoke.steps.map((s) => `- ${s.ok ? "✓" : "✗"} ${s.name} (${s.seconds}s)${s.detail ? `: ${s.detail}` : ""}`), "");
    lines.push(`Cost shown in the app: ${smoke.cost ?? "not shown"}`, "");
  }
  if (tools.length || skipped.length) {
    lines.push(`Baba's own tools, one chat each: ${tools.filter((t) => t.pass).length} of ${tools.length + skipped.length} passed`, "");
    lines.push("| Check | Result | Tools Baba used | Cost | Problems, notes and reply |", "| --- | --- | --- | --- | --- |");
    for (const t of tools) {
      const said = [...t.problems, ...t.notes.map((n) => `note: ${n}`), t.reply && `reply: ${t.reply}`].filter(Boolean).join(" · ");
      lines.push(`| ${t.id} | ${t.pass ? "PASS" : "FAIL"} | ${t.called.join(", ") || "none"} | ${t.costUsd === null ? "?" : `$${t.costUsd.toFixed(2)}`} | ${cell(said)} |`);
    }
    for (const s of skipped) lines.push(`| ${s.id} | NOT RUN | | | ${cell(s.reason)} |`);
    lines.push("");
  }
  if (chatsCost) lines.push(`Claude cost of all ${chatsCost.count} chats the app started (from Claude's records): $${chatsCost.costUsd.toFixed(2)}`, "");
  if (left.length || listed.length) lines.push(`LEFT BEHIND (remove by hand): ${[...left, ...listed].join("; ")}`, "");
  return lines.join("\n");
}

/** The whole run. Everything it creates or starts is removed or stopped again, whatever happens. */
export async function runWebsiteLive({ client, team, checksDir, apiKey, processes = realProcesses(checksDir), smoke = realSmoke, only, log = console.log, mockPort = 54399, appPort = 3300 }) {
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
  let babaId = null;
  let chatsCost = null;
  const tools = [];
  const skipped = [];
  const sessions = new Set();
  try {
    if (lock.toolkit || lock.environmentId || Object.keys(lock.agents).length) {
      log("Removing TEST items left by an earlier run…");
      const stuck = await cleanup(client, lock, save, log);
      if (stuck.length) throw new Error(`couldn't remove what an earlier run left: ${stuck.join("; ")}`);
    }
    log("Making the TEST team…");
    babaId = await createTestTeam(client, team, lock, save, log);
    const real = existsSync("baba.lock.json") ? Object.values(JSON.parse(readFileSync("baba.lock.json", "utf8")).agents ?? {}).map((a) => a.id) : [];
    if (real.includes(babaId)) throw new Error("TEST Baba has a real agent's id: stopping");
    log("Starting the stand-in database…");
    mock = await processes.startMock(mockPort, { taskCapUsd: SESSION_BUDGET_USD });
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
    let spent = dollars(result?.cost);
    for (const check of TOOL_CHECKS.filter((c) => !only || only.includes(c.id))) {
      if (spent >= TOTAL_BUDGET_USD) {
        skipped.push({ id: check.id, reason: `not started: the run had cost $${spent.toFixed(2)}, over its $${TOTAL_BUDGET_USD} limit` });
        continue;
      }
      log(`Tool check ${check.id}…`);
      let chat;
      try {
        chat = await processes.chat({ siteUrl, mockUrl, cookie, text: check.text, model: HAIKU_LOW, timeoutMs: SESSION_TIMEOUT_MS });
      } catch (e) {
        tools.push({ id: check.id, pass: false, called: [], problems: [`the chat failed: ${e instanceof Error ? e.message : String(e)}`], notes: [], reply: "", costUsd: null });
        continue;
      }
      const session = [];
      let costUsd = null;
      if (chat.sessionId) {
        sessions.add(chat.sessionId);
        try {
          for await (const event of client.beta.sessions.events.list(chat.sessionId)) session.push(event);
        } catch (e) {
          log(`Couldn't read the session's events: ${e instanceof Error ? e.message : String(e)}`);
        }
        try {
          const amount = (await client.beta.sessions.retrieve(chat.sessionId))?.usage?.list_cost?.amount;
          if (amount !== undefined && amount !== null) costUsd = Number(amount) / 100;
        } catch {
          // For the report only; the chat's cap limits the spend
        }
      }
      // Turned down: nothing is changed, and nothing waits on an approval
      for (const approval of chat.events.filter((e) => e.type === "approval")) {
        await processes.decide({ siteUrl, cookie, workspaceId: chat.workspaceId, conversationId: chat.conversationId, toolUseId: approval.toolUseId, allow: false }).catch((e) => log(`Couldn't turn down the approval: ${e instanceof Error ? e.message : String(e)}`));
      }
      spent += costUsd ?? 0;
      const verdict = { ...analyseToolCheck(check, { stream: chat.events, session }), costUsd };
      tools.push(verdict);
      log(`${verdict.pass ? "PASS" : "FAIL"} ${check.id}${costUsd === null ? "" : ` ($${costUsd.toFixed(2)})`}${verdict.problems.length ? `: ${verdict.problems.join("; ")}` : ""}`);
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    log(`Stopped: ${error}`);
  } finally {
    // The app first, so nothing starts on agents that are being archived
    if (app) await app.stop().catch(() => {});
    const archived = babaId ? await archiveAppSessions(client, babaId, sessions, log) : { costUsd: 0, left: [], count: 0 };
    chatsCost = archived.count ? archived : null;
    if (mock) await mock.stop().catch(() => {});
    left = [...archived.left, ...(await cleanup(client, lock, save, log))];
    if (!left.length) rmSync(lockFile, { force: true });
    else log(`${LOCK_NAME} kept at ${lockFile} with the ids above; the next run removes them first.`);
  }
  const listed = await leftovers(client);
  const pass = Boolean(result?.ok) && !error && tools.every((t) => t.pass) && !skipped.length && !left.length && !listed.length;
  writeFileSync(join(checksDir, REPORT_NAME), reportMarkdown({ pass, smoke: result, tools, skipped, chatsCost, error, health, left, listed }));
  return { pass, smoke: result, tools, skipped, error, health, left, listed };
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
  const at = process.argv.indexOf("--only");
  const only = at > 0 ? (process.argv[at + 1] ?? "").split(",").filter(Boolean) : undefined;
  const unknown = (only ?? []).filter((id) => !TOOL_CHECKS.some((c) => c.id === id));
  if (unknown.length) throw new Error(`no tool check called ${unknown.join(", ")} (they are: ${TOOL_CHECKS.map((c) => c.id).join(", ")})`);
  const result = await runWebsiteLive({ client: new Anthropic({ apiKey }), team, checksDir, apiKey, only });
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
