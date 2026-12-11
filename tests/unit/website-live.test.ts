import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The live test only ever runs on the test profile: load the team the same way it does
process.env.BABA_PROFILE = "test";

type Env = Record<string, string | undefined>;
type Smoke = { ok: boolean; steps: { name: string; ok: boolean; seconds: string; detail?: string }[]; cost: string | null };
type ToolCheck = { id: string; text: string; tools: string[]; card?: string[]; approval?: string };
type ToolResult = { id: string; pass: boolean; called: string[]; problems: string[]; costUsd: number | null };
type Live = {
  TOOL_CHECKS: ToolCheck[];
  appEnv: (opts: { base: Env; apiKey: string; babaId: string; environmentId: string; mockUrl: string; siteUrl: string }) => Env;
  runWebsiteLive: (opts: Record<string, unknown>) => Promise<{ pass: boolean; smoke: Smoke | null; tools: ToolResult[]; left: string[]; listed: string[] }>;
  realProcesses: (checksDir: string) => { startMock: (port: number, options: { taskCapUsd: number }) => Promise<{ stop: () => Promise<void> }> };
};
const load = async () => ({
  live: (await import("../../tests/live/website-live.mjs")) as unknown as Live,
  team: await import("../../baba/team.mjs"),
});

const KEY = "sk-ant-test-0000";

test("website live test: the app gets the key and TEST Baba's ids, pointed at the stand-in database, and nothing else secret", async () => {
  const { live } = await load();
  const base: Env = {
    PATH: "/usr/bin",
    HOME: "/root",
    HTTPS_PROXY: "http://proxy:8080",
    NODE_EXTRA_CA_CERTS: "/ca.crt",
    BABA_TEST_CLAUDE_KEY: KEY,
    ANTHROPIC_API_KEY: "sk-ant-other",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:54399",
    AWS_ACCESS_KEY_ID: "AKIA0000",
    AWS_SECRET_ACCESS_KEY: "secret",
    STRIPE_SECRET_KEY: "sk_live_x",
    BABA_AGENT_ID: "agent_real",
    SUPABASE_SECRET_KEY: "sb_secret_real",
  };
  const env = live.appEnv({ base, apiKey: KEY, babaId: "agent_test", environmentId: "env_test", mockUrl: "http://127.0.0.1:54399", siteUrl: "http://localhost:3300" });
  assert.equal(env.ANTHROPIC_API_KEY, KEY);
  assert.equal(env.BABA_AGENT_ID, "agent_test");
  assert.equal(env.BABA_ENVIRONMENT_ID, "env_test");
  assert.equal(env.BABA_PROFILE, "test");
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, "http://127.0.0.1:54399");
  assert.equal(env.SUPABASE_SECRET_KEY, "sb_secret_mock");
  assert.equal(env.NEXT_PUBLIC_SITE_URL, "http://localhost:3300");
  // What the app needs to run, and reach Claude through a proxy
  for (const name of ["PATH", "HOME", "HTTPS_PROXY", "NODE_EXTRA_CA_CERTS"]) assert.equal(env[name], base[name], name);
  // Real Claude (not the stand-in), and no other secret from this machine
  assert.ok(!("ANTHROPIC_BASE_URL" in env), "ANTHROPIC_BASE_URL would send Claude calls to the stand-in");
  for (const name of ["BABA_TEST_CLAUDE_KEY", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "STRIPE_SECRET_KEY"]) assert.ok(!(name in env), `${name} reached the app`);
});

const iterate = <T>(items: T[]) =>
  (async function* () {
    for (const item of items) yield item;
  })();

/** A pretend Claude client that only makes and removes TEST items (the app's own calls are the app's). */
function fakeClient() {
  const calls: { what: string; args: unknown[] }[] = [];
  type Session = { agent: string; cents: number; events: Record<string, unknown>[]; archived: boolean };
  const state = { skills: new Map<string, string[]>(), agents: new Map<string, string>(), envs: new Map<string, string>(), sessions: new Map<string, Session>() };
  let n = 0;
  const id = (p: string) => `${p}_${++n}`;
  const client = {
    skills: {
      create: async () => {
        const skill = id("skill");
        state.skills.set(skill, ["skillver_a"]);
        return { id: skill, latest_version_id: "skillver_a" };
      },
      versions: {
        create: async (skill: string) => ({ id: (state.skills.get(skill)!.push("v2"), "v2") }),
        list: (skill: string) => iterate((state.skills.get(skill) ?? []).map((v) => ({ id: v }))),
        delete: async () => {},
      },
      delete: async (skill: string) => void state.skills.delete(skill),
      list: () => iterate([...state.skills.keys()].map((s) => ({ id: s, display_name: "Baba toolkit TEST" }))),
    },
    beta: {
      sessions: {
        list: (params: { agent_id?: string }) => iterate([...state.sessions].filter(([, x]) => !x.archived && x.agent === params.agent_id).map(([i]) => ({ id: i }))),
        retrieve: async (session: string) => ({ id: session, usage: { list_cost: { amount: String(state.sessions.get(session)!.cents), currency: "USD" } } }),
        archive: async (session: string) => {
          calls.push({ what: "sessions.archive", args: [session] });
          state.sessions.get(session)!.archived = true;
        },
        events: {
          list: (session: string) => iterate(state.sessions.get(session)?.events ?? []),
          send: async () => {},
        },
      },
      environments: {
        create: async (p: { name: string }) => {
          const env = id("env");
          state.envs.set(env, p.name);
          return { id: env };
        },
        delete: async (env: string) => void state.envs.delete(env),
        list: () => iterate([...state.envs].map(([i, name]) => ({ id: i, name }))),
      },
      agents: {
        create: async (p: { name: string; model: unknown }) => {
          calls.push({ what: "agents.create", args: [p.name, p.model] });
          const agent = id("agent");
          state.agents.set(agent, p.name);
          return { id: agent, version: 1 };
        },
        archive: async (agent: string) => {
          calls.push({ what: "agents.archive", args: [state.agents.get(agent)] });
          state.agents.delete(agent);
        },
        list: () => iterate([...state.agents].map(([i, name]) => ({ id: i, name }))),
      },
    },
  };
  return { client, calls, state };
}

/** Pretend processes: records how the stand-in database and the app were started and stopped. */
function fakeProcesses(order: string[]) {
  const seen: { buildEnv?: Env; appEnv?: Env; appPort?: number; mockPort?: number; mockOptions?: unknown } = {};
  const processes = {
    startMock: async (port: number, options?: unknown) => {
      seen.mockPort = port;
      seen.mockOptions = options;
      order.push("mock started");
      return { stop: async () => void order.push("mock stopped") };
    },
    build: async (env: Env) => {
      seen.buildEnv = env;
      order.push("built");
    },
    startApp: async (port: number, env: Env) => {
      seen.appPort = port;
      seen.appEnv = env;
      order.push("app started");
      return { stop: async () => void order.push("app stopped") };
    },
    cookie: async () => "base64-session",
    health: async () => ({ status: 200, body: '{"status":"ok"}' }),
    chat: (async () => {
      throw new Error("no chat world");
    }) as (opts: { text: string; model: unknown }) => Promise<{ conversationId: string; sessionId: string | null; events: Record<string, unknown>[] }>,
    decide: (async () => {}) as (opts: { conversationId: string; toolUseId: string; allow: boolean }) => Promise<void>,
  };
  return { processes, seen };
}

test("website live test: the real app on TEST Baba runs the smoke test on Haiku only, then everything is stopped and removed", async () => {
  const { live, team } = await load();
  const before = readFileSync("baba.lock.json", "utf8");
  const checksDir = mkdtempSync(join(tmpdir(), "website-live-"));
  const order: string[] = [];
  const { client, calls, state } = fakeClient();
  const { processes, seen } = fakeProcesses(order);
  let smokeOpts: Record<string, unknown> = {};
  const smoke = async (opts: Record<string, unknown>) => {
    smokeOpts = opts;
    order.push("smoke");
    return { ok: true, steps: [{ name: "Baba replies", ok: true, seconds: "3.1", detail: "6 × 7 = 42" }], cost: "$0.02" };
  };
  const result = await live.runWebsiteLive({ client, team, checksDir, apiKey: KEY, processes, smoke, only: [], log: () => {} });

  assert.equal(result.pass, true);
  // The TEST team, on Haiku low
  const created = calls.filter((c) => c.what === "agents.create");
  assert.equal(created.length, (team as unknown as { specialists: unknown[] }).specialists.length + 1);
  for (const c of created) assert.deepEqual(c.args[1], { id: "claude-haiku-5-5", effort: "low" });
  // The app runs as TEST Baba (not a real agent), with the key; the build doesn't get the key
  const babaId = seen.appEnv!.BABA_AGENT_ID!;
  const realIds = Object.values((JSON.parse(before) as { agents?: Record<string, { id: string }> }).agents ?? {}).map((a) => a.id);
  assert.match(babaId, /^agent_\d+$/);
  assert.ok(!realIds.includes(babaId));
  assert.equal(seen.appEnv!.ANTHROPIC_API_KEY, KEY);
  assert.equal(seen.buildEnv!.NEXT_PUBLIC_SUPABASE_URL, `http://127.0.0.1:${seen.mockPort}`);
  assert.ok(!("ANTHROPIC_API_KEY" in seen.buildEnv!), "the build got the key");
  // The app starts each chat's Claude session itself: its workspace caps every chat at $0.50
  assert.deepEqual(seen.mockOptions, { taskCapUsd: 0.5 });
  // The smoke test: signed in to the stand-in, Haiku 5.5 · Low then Haiku 5.5 · Medium
  assert.equal(smokeOpts.baseUrl, `http://localhost:${seen.appPort}`);
  assert.equal(smokeOpts.signedIn, true);
  assert.deepEqual(smokeOpts.secondModel, { model: "Haiku 5.5", effort: "Medium" });
  // Stopped and removed: the app stops before the team goes, so nothing starts on agents being archived
  assert.deepEqual(order, ["mock started", "built", "app started", "smoke", "app stopped", "mock stopped"]);
  assert.equal(state.agents.size + state.envs.size + state.skills.size, 0);
  assert.equal(calls.filter((c) => c.what === "agents.archive")[0].args[0], "TEST toolkit – Baba");
  assert.deepEqual(result.listed, []);
  assert.equal(existsSync(join(checksDir, "website-live-lock.json")), false);
  const report = readFileSync(join(checksDir, "website-live-report.md"), "utf8");
  for (const text of ["PASS", "Baba replies", "6 × 7 = 42", "$0.02", '{"status":"ok"}']) assert.ok(report.includes(text), `report lacks ${text}`);
  assert.equal(readFileSync("baba.lock.json", "utf8"), before);
});

test("website live test: a smoke failure, or the app not starting, still stops everything and removes the TEST team", async () => {
  const { live, team } = await load();
  for (const failure of ["smoke", "app"]) {
    const checksDir = mkdtempSync(join(tmpdir(), "website-live-"));
    const order: string[] = [];
    const { client, state } = fakeClient();
    const { processes } = fakeProcesses(order);
    if (failure === "app") {
      processes.startApp = async () => {
        throw new Error("the app didn't answer on port 3300 within 90s");
      };
    }
    const smoke = async () => ({ ok: false, steps: [{ name: "Baba replies", ok: false, seconds: "300.0", detail: "timed out" }], cost: null });
    const result = await live.runWebsiteLive({ client, team, checksDir, apiKey: KEY, processes, smoke, only: [], log: () => {} });
    assert.equal(result.pass, false, failure);
    assert.ok(order.includes("mock stopped"), `${failure}: the stand-in database was left running`);
    if (failure === "smoke") assert.ok(order.includes("app stopped"), "the app was left running");
    assert.equal(state.agents.size + state.envs.size + state.skills.size, 0, `${failure}: TEST items left`);
    const report = readFileSync(join(checksDir, "website-live-report.md"), "utf8");
    assert.match(report, failure === "app" ? /didn't answer on port 3300/ : /timed out/);
  }
});

test("website live test: the stand-in database it starts caps every chat at what it was given, with no made-up spending counted against its limits", async () => {
  const { live } = await load();
  const port = 54_500 + Math.floor(Math.random() * 400);
  const mock = await live.realProcesses(mkdtempSync(join(tmpdir(), "website-live-"))).startMock(port, { taskCapUsd: 0.5 });
  try {
    const rows = (await (await fetch(`http://127.0.0.1:${port}/rest/v1/workspaces?select=*`, { headers: { apikey: "sb_secret_mock" } })).json()) as { task_cap_usd: number }[];
    assert.ok(rows.length > 0);
    for (const row of rows) assert.equal(row.task_cap_usd, 0.5);
    // The app adds up tasks' costs for the monthly and daily limits: only the run's own chats count
    const tasks = (await (await fetch(`http://127.0.0.1:${port}/rest/v1/tasks?select=*`, { headers: { apikey: "sb_secret_mock" } })).json()) as { cost_cents: number | null }[];
    assert.ok(tasks.length > 0);
    assert.equal(tasks.reduce((sum, t) => sum + (t.cost_cents ?? 0), 0), 0);
    // One "model for new chats" row per person at most, as the real table's primary key allows
    // (two rows made the app's model picks unavailable, logged as "multiple (or no) rows returned")
    const picks = (await (await fetch(`http://127.0.0.1:${port}/rest/v1/user_chat_settings?select=*`, { headers: { apikey: "sb_secret_mock" } })).json()) as { user_id: string }[];
    assert.equal(new Set(picks.map((p) => p.user_id)).size, picks.length, "one row per person");
  } finally {
    await mock.stop();
  }
});

/**
 * A pretend world for the tools check: each chat makes a session on TEST Baba in the fake client,
 * in which Baba uses the check's first tool and the app answers it (or shows the approval card).
 * `change` alters one check's chat: what Baba did (session events) and what the app streamed.
 */
function toolWorld(
  live: Live,
  client: ReturnType<typeof fakeClient>,
  processes: ReturnType<typeof fakeProcesses>["processes"],
  opts: { cents?: number; change?: Record<string, (w: { session: Record<string, unknown>[]; stream: Record<string, unknown>[] }) => void> } = {},
) {
  const chats: { text: string; model: unknown }[] = [];
  const decisions: { toolUseId: string; allow: boolean }[] = [];
  let n = 0;
  processes.chat = async ({ text, model }) => {
    chats.push({ text, model });
    const check = live.TOOL_CHECKS.find((c) => c.text === text)!;
    const sessionId = `sesn_${++n}`;
    const useId = `tu_${n}`;
    const tool = check.approval ?? check.tools[0];
    const session: Record<string, unknown>[] = [{ type: "agent.custom_tool_use", id: useId, name: tool, input: {} }];
    if (!check.approval) session.push({ type: "user.custom_tool_result", custom_tool_use_id: useId, is_error: false, content: [{ type: "text", text: "Done." }] });
    const stream: Record<string, unknown>[] = [{ type: "session", sessionId }];
    for (const card of check.card?.slice(0, 1) ?? []) stream.push({ type: card, id: useId });
    // As the app sends it: the card's toolName is the step's friendly label, not the tool's name
    if (check.approval) stream.push({ type: "approval", toolUseId: useId, toolName: "Creating a workflow", summary: "Create a workflow" });
    stream.push({ type: "message", id: "m1", text: "All done." }, { type: "done", reason: check.approval ? "needs_approval" : "end_turn" });
    opts.change?.[check.id]?.({ session, stream });
    const babaId = [...client.state.agents].find(([, name]) => name === "TEST toolkit – Baba")![0];
    client.state.sessions.set(sessionId, { agent: babaId, cents: opts.cents ?? 2, events: session, archived: false });
    return { conversationId: `conv_${n}`, sessionId, events: stream };
  };
  processes.decide = async ({ toolUseId, allow }) => void decisions.push({ toolUseId, allow });
  return { chats, decisions };
}

const passingSmoke = async () => ({ ok: true, steps: [{ name: "Baba replies", ok: true, seconds: "3.1" }], cost: "$0.03" });

test("website live test: each of Baba's own tools is asked for in its own chat on Haiku low; a tool needing approval is turned down; every chat's session is archived", async () => {
  const { live, team } = await load();
  const checksDir = mkdtempSync(join(tmpdir(), "website-live-"));
  const client = fakeClient();
  const { processes } = fakeProcesses([]);
  const { chats, decisions } = toolWorld(live, client, processes);
  const result = await live.runWebsiteLive({ client: client.client, team, checksDir, apiKey: KEY, processes, smoke: passingSmoke, log: () => {} });

  assert.equal(result.pass, true);
  assert.equal(result.tools.length, live.TOOL_CHECKS.length);
  assert.ok(live.TOOL_CHECKS.length >= 15);
  for (const t of result.tools) assert.equal(t.pass, true, `${t.id}: ${t.problems.join("; ")}`);
  // Each chat asks for Haiku 5.5 at low effort
  for (const chat of chats) assert.deepEqual(chat.model, { model: "claude-haiku-5-5", effort: "low" });
  // Approvals are turned down, so nothing is changed and nothing waits
  const approvals = live.TOOL_CHECKS.filter((c) => c.approval);
  assert.ok(approvals.length >= 1);
  assert.equal(decisions.length, approvals.length);
  for (const d of decisions) assert.equal(d.allow, false);
  // Every session the app made on TEST Baba is archived, before TEST Baba itself
  assert.ok([...client.state.sessions.values()].every((x) => x.archived));
  const firstAgentArchive = client.calls.findIndex((c) => c.what === "agents.archive");
  const lastSessionArchive = client.calls.map((c) => c.what).lastIndexOf("sessions.archive");
  assert.ok(lastSessionArchive >= 0 && lastSessionArchive < firstAgentArchive, "sessions archived after the agents");
  const report = readFileSync(join(checksDir, "website-live-report.md"), "utf8");
  for (const check of live.TOOL_CHECKS) assert.ok(report.includes(check.id), `report lacks ${check.id}`);
  assert.match(report, /\$0\.\d\d/); // the chats' total cost
});

test("website live test: a tool Baba didn't use, an error answer from the app, a missing box, or an error in the chat fails that check and is reported", async () => {
  const { live, team } = await load();
  const checksDir = mkdtempSync(join(tmpdir(), "website-live-"));
  const client = fakeClient();
  const { processes } = fakeProcesses([]);
  toolWorld(live, client, processes, {
    change: {
      memory_save: (w) => void w.session.splice(0), // Baba answered without the tool
      notify_me: (w) => {
        (w.session[1] as { is_error: boolean }).is_error = true;
        (w.session[1] as { content: unknown }).content = [{ type: "text", text: "Couldn't save the notification: relation missing" }];
      },
      cloudflare: (w) => void w.stream.splice(1, 1), // no secure box shown
      site_list: (w) => void w.stream.splice(1, 0, { type: "error", message: "Something went wrong on our side" }),
    },
  });
  const result = await live.runWebsiteLive({ client: client.client, team, checksDir, apiKey: KEY, processes, smoke: passingSmoke, log: () => {} });

  assert.equal(result.pass, false);
  const failed = result.tools.filter((t) => !t.pass).map((t) => t.id).sort();
  assert.deepEqual(failed, ["cloudflare", "memory_save", "notify_me", "site_list"]);
  const report = readFileSync(join(checksDir, "website-live-report.md"), "utf8");
  for (const text of ["didn't use memory_save", "Couldn't save the notification: relation missing", "cloudflare_request", "Something went wrong on our side"]) assert.ok(report.includes(text), `report lacks ${text}`);
});

test("website live test: no new chat starts once the run has cost $5, and `only` picks which tool checks run", async () => {
  const { live, team } = await load();
  {
    const client = fakeClient();
    const { processes } = fakeProcesses([]);
    const { chats } = toolWorld(live, client, processes, { cents: 20 });
    const smoke = async () => ({ ok: true, steps: [], cost: "$4.90" });
    const checksDir = mkdtempSync(join(tmpdir(), "website-live-"));
    const result = await live.runWebsiteLive({ client: client.client, team, checksDir, apiKey: KEY, processes, smoke, log: () => {} });
    assert.equal(chats.length, 1);
    assert.equal(result.pass, false);
    assert.match(readFileSync(join(checksDir, "website-live-report.md"), "utf8"), /\$5/);
  }
  {
    const client = fakeClient();
    const { processes } = fakeProcesses([]);
    const { chats } = toolWorld(live, client, processes);
    const checksDir = mkdtempSync(join(tmpdir(), "website-live-"));
    const result = await live.runWebsiteLive({ client: client.client, team, checksDir, apiKey: KEY, processes, smoke: passingSmoke, only: ["slack", "memory_list"], log: () => {} });
    assert.deepEqual(result.tools.map((t) => t.id).sort(), ["memory_list", "slack"]);
    assert.equal(chats.length, 2);
  }
});

test("website live test: web search is checked through the real app (search_web runs on Baba's server)", async () => {
  const live = (await import("../../tests/live/website-live.mjs")) as unknown as { TOOL_CHECKS: { id: string; tools: string[]; text: string }[] };
  const check = live.TOOL_CHECKS.find((c) => c.id === "search_web");
  assert.ok(check, "no search_web check");
  assert.deepEqual(check.tools, ["search_web"]);
  assert.match(check.text, /search the web/i);
});
