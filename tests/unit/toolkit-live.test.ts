import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The live test only ever runs on the test profile: load the team the same way it does
process.env.BABA_PROFILE = "test";

type Team = { specialists: { key: string; name: string; model: { id: string; effort?: string } }[]; baba: { key: string; model: { id: string; effort?: string } } };
type Live = {
  SCENARIOS: { key: string; message: string }[];
  runLive: (opts: Record<string, unknown>) => Promise<{
    rows: { key: string; skipped?: string; analysis?: { pass: boolean; scripts: string[] } }[];
    total: number;
    left: string[];
    listed: string[];
    pass: boolean;
  }>;
  assertCheapModels: (team: unknown) => void;
};

const load = async () => ({
  live: (await import("../../tests/live/toolkit-live.mjs")) as unknown as Live,
  team: (await import("../../baba/team.mjs")) as unknown as Team,
});

/** A pretend Claude client: every session runs one fitting toolkit script and names it in its report. */
function fakeClient({ costCents = "30", failArchive = false } = {}) {
  const calls: { what: string; args: unknown[] }[] = [];
  const live = { skills: new Map<string, string[]>(), agents: new Map<string, string>(), envs: new Map<string, string>() };
  const sessionAgent = new Map<string, string>();
  const agentKey = new Map<string, string>();
  let n = 0;
  const id = (p: string) => `${p}_${++n}`;
  const iterate = <T>(items: T[]) =>
    (async function* () {
      for (const item of items) yield item;
    })();
  const SCRIPT: Record<string, string> = {
    "TEST toolkit – Writer": "check_doc.py",
    "TEST toolkit – Finance Analyst": "check_xlsx.py",
    "TEST toolkit – Sales & Outreach": "check_csv.py",
    "TEST toolkit – Social Media Manager": "check_text.py",
    "TEST toolkit – Customer Support": "check_privacy.py",
    "TEST toolkit – UI/UX Designer": "check_contrast.py",
  };
  const client = {
    skills: {
      create: async (p: { display_name: string; files: File[] }) => {
        calls.push({ what: "skills.create", args: [p.display_name, p.files.map((f) => f.name)] });
        const skill = id("skill");
        live.skills.set(skill, ["skillver_a"]);
        return { id: skill, latest_version_id: "skillver_a", display_name: p.display_name };
      },
      versions: {
        create: async (skill: string) => {
          const version = id("skillver");
          live.skills.set(skill, [...(live.skills.get(skill) ?? []), version]);
          return { id: version };
        },
        list: (skill: string) => iterate((live.skills.get(skill) ?? []).map((v) => ({ id: v }))),
        // Like the real API (live run, 2026-12-11): a skill's only version can't be deleted on its own
        delete: async (version: string, p: { skill_id: string }) => {
          calls.push({ what: "versions.delete", args: [version, p.skill_id] });
          const versions = live.skills.get(p.skill_id) ?? [];
          if (versions.length <= 1) throw new Error("400 cannot delete a Skill's only version. Delete the Skill, or create another version first");
          live.skills.set(p.skill_id, versions.filter((v) => v !== version));
        },
      },
      delete: async (skill: string) => {
        calls.push({ what: "skills.delete", args: [skill] });
        if ((live.skills.get(skill) ?? []).length > 1) throw new Error("400 delete the skill's other versions first");
        live.skills.delete(skill);
      },
      list: () => iterate([...live.skills.keys()].map((s) => ({ id: s, display_name: "Baba toolkit TEST" }))),
    },
    beta: {
      environments: {
        create: async (p: { name: string }) => {
          calls.push({ what: "environments.create", args: [p.name] });
          const env = id("env");
          live.envs.set(env, p.name);
          return { id: env };
        },
        delete: async (env: string) => {
          calls.push({ what: "environments.delete", args: [env] });
          live.envs.delete(env);
        },
        list: () => iterate([...live.envs].map(([i, name]) => ({ id: i, name }))),
      },
      agents: {
        create: async (p: { name: string; model: { id: string; effort: string }; skills: { skill_id: string }[] }) => {
          calls.push({ what: "agents.create", args: [p.name, p.model, p.skills] });
          const agent = id("agent");
          live.agents.set(agent, p.name);
          agentKey.set(agent, p.name);
          return { id: agent, version: 1 };
        },
        archive: async (agent: string) => {
          calls.push({ what: "agents.archive", args: [agent] });
          if (failArchive) throw new Error("500 server error");
          live.agents.delete(agent);
        },
        list: () => iterate([...live.agents].map(([i, name]) => ({ id: i, name }))),
      },
      sessions: {
        create: async (p: { agent: string; budget: unknown }) => {
          calls.push({ what: "sessions.create", args: [p.agent, p.budget] });
          const session = id("sesn");
          sessionAgent.set(session, p.agent);
          return { id: session };
        },
        retrieve: async () => ({ usage: { list_cost: { amount: costCents, currency: "USD" } } }),
        archive: async (session: string) => {
          calls.push({ what: "sessions.archive", args: [session] });
        },
        events: {
          send: async () => {},
          stream: async (session: string) => {
            const script = SCRIPT[agentKey.get(sessionAgent.get(session)!)!];
            const command = `python3 /skills/baba-toolkit-test/scripts/${script} /mnt/session/outputs/x`;
            return iterate([
              { type: "agent.tool_use", id: "tu_r", name: "read", input: { file_path: "/skills/baba-toolkit-test/SKILL.md" } },
              { type: "agent.tool_use", id: "tu_b", name: "bash", input: { command } },
              { type: "agent.tool_result", tool_use_id: "tu_b", content: [{ type: "text", text: "OK: fine\nRESULT: 0 problems, 1 check" }] },
              { type: "agent.message", content: [{ type: "text", text: `Done. Checks run: ${script.replace(".py", "")} (0 problems, 1 check looked at).` }] },
              { type: "session.status_idle", stop_reason: { type: "end_turn" } },
            ]);
          },
        },
      },
    },
  };
  return { client, calls, live };
}

test("live toolkit test: test copies on Haiku low, capped sessions, everything removed", async () => {
  const { live, team } = await load();
  const before = readFileSync("baba.lock.json", "utf8");
  const checksDir = mkdtempSync(join(tmpdir(), "toolkit-live-"));
  const { client, calls, live: state } = fakeClient();
  const result = await live.runLive({ client, team, checksDir, log: () => {} });

  assert.equal(result.pass, true, JSON.stringify(result.rows));
  assert.equal(result.rows.length, 6);
  // Only test copies: the skill, the environment and the agents carry TEST names
  const skill = calls.find((c) => c.what === "skills.create")!;
  assert.equal(skill.args[0], "Baba toolkit TEST");
  assert.ok((skill.args[1] as string[]).every((name) => name.startsWith("baba-toolkit-test/")), "files not in the test skill's folder");
  assert.deepEqual(calls.find((c) => c.what === "environments.create")!.args, ["Baba toolkit test"]);
  const agents = calls.filter((c) => c.what === "agents.create");
  assert.equal(agents.length, 6);
  for (const a of agents) {
    assert.match(a.args[0] as string, /^TEST toolkit – /);
    assert.deepEqual(a.args[1], { id: "claude-haiku-5-5", effort: "low" });
    assert.ok((a.args[2] as { skill_id: string }[]).some((s) => s.skill_id.startsWith("skill_")), "the test skill isn't attached");
  }
  // Every session capped at $0.50 (in cents), and archived
  const sessions = calls.filter((c) => c.what === "sessions.create");
  assert.equal(sessions.length, 6);
  for (const s of sessions) assert.deepEqual(s.args[1], { type: "limit", max_list_cost: { amount: "50", currency: "USD" } });
  assert.equal(calls.filter((c) => c.what === "sessions.archive").length, 6);
  assert.ok(Math.abs(result.total - 1.8) < 1e-9, String(result.total));
  // Cleanup: agents archived, environment and skill (with its versions) deleted, nothing listed after
  assert.equal(calls.filter((c) => c.what === "agents.archive").length, 6);
  assert.equal(calls.filter((c) => c.what === "environments.delete").length, 1);
  assert.equal(calls.filter((c) => c.what === "skills.delete").length, 1);
  assert.equal(state.skills.size + state.agents.size + state.envs.size, 0);
  assert.deepEqual(result.listed, []);
  assert.equal(existsSync(join(checksDir, "live-lock.json")), false);
  // The report, and the real lock untouched
  const report = readFileSync(join(checksDir, "live-report.md"), "utf8");
  for (const text of ["## writer: PASS", "SKILL.md read: yes", "check_doc: RESULT: 0 problems, 1 check", "Report names the checks: yes", "Total cost: $1.80"]) {
    assert.ok(report.includes(text), `report lacks ${text}`);
  }
  assert.equal(readFileSync("baba.lock.json", "utf8"), before);
});

test("live toolkit test: no new session once the total passes $5", async () => {
  const { live, team } = await load();
  const checksDir = mkdtempSync(join(tmpdir(), "toolkit-live-"));
  const { client, calls } = fakeClient({ costCents: "200" }); // $2 a session
  const result = await live.runLive({ client, team, checksDir, log: () => {} });
  assert.equal(calls.filter((c) => c.what === "sessions.create").length, 3); // $2, $4, $6: then stop
  assert.equal(result.rows.filter((r) => r.skipped).length, 3);
  assert.equal(calls.filter((c) => c.what === "agents.archive").length, 6); // still all cleaned up
});

test("live toolkit test: a cleanup failure keeps the ids for the next run, and --only runs just those scenarios", async () => {
  const { live, team } = await load();
  const checksDir = mkdtempSync(join(tmpdir(), "toolkit-live-"));
  const logs: string[] = [];
  const { client, calls } = fakeClient({ failArchive: true });
  const result = await live.runLive({ client, team, checksDir, only: ["designer"], log: (m: string) => logs.push(m) });
  assert.equal(calls.filter((c) => c.what === "sessions.create").length, 1);
  assert.equal(result.pass, false);
  assert.equal(result.left.length, 1);
  assert.ok(logs.some((l) => /archive agent_\d+ by hand/.test(l)), logs.join("\n"));
  const kept = JSON.parse(readFileSync(join(checksDir, "live-lock.json"), "utf8"));
  assert.equal(Object.keys(kept.agents).length, 1);
  assert.equal(kept.environmentId, undefined); // what could be removed was removed
});

test("live toolkit test refuses anything but Haiku 5.5 at low effort", async () => {
  const { live, team } = await load();
  live.assertCheapModels(team); // the test profile passes
  const pricey = { ...team, specialists: [{ ...team.specialists[0], model: { id: "claude-sonnet-5-5", effort: "medium" } }] };
  assert.throws(() => live.assertCheapModels(pricey), /not claude-haiku-5-5 at low effort/);
});

test("the live test reads the key from BABA_TEST_CLAUDE_KEY first, because cloud sessions hold back ANTHROPIC_API_KEY", async () => {
  const live = (await import("../../tests/live/toolkit-live.mjs")) as unknown as { liveApiKey: (env: Record<string, string | undefined>) => string };
  assert.equal(live.liveApiKey({ BABA_TEST_CLAUDE_KEY: "from-baba", ANTHROPIC_API_KEY: "from-anthropic" }), "from-baba");
  assert.equal(live.liveApiKey({ ANTHROPIC_API_KEY: "from-anthropic" }), "from-anthropic");
  assert.equal(live.liveApiKey({ BABA_TEST_CLAUDE_KEY: "  ", ANTHROPIC_API_KEY: "" }), "");
  assert.equal(live.liveApiKey({}), "");
});

test("live toolkit test cleanup: a skill with several versions is deleted down to its last one, then the skill", async () => {
  const live = (await import("../../tests/live/toolkit-live.mjs")) as unknown as {
    cleanup: (client: unknown, lock: Record<string, unknown>, save: () => void, log: (line: string) => void) => Promise<string[]>;
  };
  const { client, calls, live: state } = fakeClient();
  const skill = await client.skills.create({ display_name: "Baba toolkit TEST", files: [] });
  await client.skills.versions.create(skill.id);
  await client.skills.versions.create(skill.id);
  const lock: Record<string, unknown> = { toolkit: { id: skill.id, version: "x" }, agents: {} };
  const left = await live.cleanup(client, lock, () => {}, () => {});
  assert.deepEqual(left, []);
  assert.equal(state.skills.size, 0);
  assert.equal(lock.toolkit, undefined);
  assert.equal(calls.filter((c) => c.what === "versions.delete").length, 2);
  assert.ok(calls.findIndex((c) => c.what === "versions.delete") < calls.findIndex((c) => c.what === "skills.delete"));
});

test("live report: a command that runs two checks shows both, and a plain-English name like 'document checker' counts", async () => {
  const live = (await import("../../tests/live/toolkit-live.mjs")) as unknown as {
    analyse: (key: string, out: Record<string, unknown>) => { results: { tool: string; result: string }[]; namesChecks: boolean; pass: boolean };
  };
  const command = "python3 /skills/baba-toolkit-test/scripts/check_contrast.py --palette p.md && python3 /skills/baba-toolkit-test/scripts/check_text.py --text 'x' --kind instagram";
  const a = live.analyse("designer", {
    text: "I ran the contrast checker on the palette.",
    commands: [command],
    reads: [],
    runs: [{ command, output: "OK: fine\nRESULT: 0 problems, 0 checks\nERROR: --kind must be one of: …" }],
  });
  assert.deepEqual(a.results, [{ tool: "check_contrast + check_text", result: "RESULT: 0 problems, 0 checks | ERROR: --kind must be one of: …" }]);
  assert.equal(a.namesChecks, true);
  assert.equal(a.pass, true);
  const silent = live.analyse("designer", { text: "All done.", commands: [command], reads: [], runs: [] });
  assert.equal(silent.namesChecks, false);
});
