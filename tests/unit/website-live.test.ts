import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The live test only ever runs on the test profile: load the team the same way it does
process.env.BABA_PROFILE = "test";

type Env = Record<string, string | undefined>;
type Smoke = { ok: boolean; steps: { name: string; ok: boolean; seconds: string; detail?: string }[]; cost: string | null };
type Live = {
  appEnv: (opts: { base: Env; apiKey: string; babaId: string; environmentId: string; mockUrl: string; siteUrl: string }) => Env;
  runWebsiteLive: (opts: Record<string, unknown>) => Promise<{ pass: boolean; smoke: Smoke | null; left: string[]; listed: string[] }>;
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
  const state = { skills: new Map<string, string[]>(), agents: new Map<string, string>(), envs: new Map<string, string>() };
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
  const seen: { buildEnv?: Env; appEnv?: Env; appPort?: number; mockPort?: number } = {};
  const processes = {
    startMock: async (port: number) => {
      seen.mockPort = port;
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
  const result = await live.runWebsiteLive({ client, team, checksDir, apiKey: KEY, processes, smoke, log: () => {} });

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
    const result = await live.runWebsiteLive({ client, team, checksDir, apiKey: KEY, processes, smoke, log: () => {} });
    assert.equal(result.pass, false, failure);
    assert.ok(order.includes("mock stopped"), `${failure}: the stand-in database was left running`);
    if (failure === "smoke") assert.ok(order.includes("app stopped"), "the app was left running");
    assert.equal(state.agents.size + state.envs.size + state.skills.size, 0, `${failure}: TEST items left`);
    const report = readFileSync(join(checksDir, "website-live-report.md"), "utf8");
    assert.match(report, failure === "app" ? /didn't answer on port 3300/ : /timed out/);
  }
});
