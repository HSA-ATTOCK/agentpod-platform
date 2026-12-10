import assert from "node:assert/strict";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

type Lock = { toolkit?: { id?: string; version?: string; hash?: string } };
type Upload = { name: string; size: number };
type Mod = {
  toolkitFiles: (dir?: string, skillName?: string) => { name: string; data: Buffer }[];
  toolkitHash: (files: { name: string; data: Buffer }[]) => string;
  syncToolkit: (client: unknown, lock: Lock, opts?: Record<string, unknown>) => Promise<{ id: string; version: string; hash: string }>;
};

const ROOT = new URL("../../", import.meta.url).pathname;
const load = async () => (await import("../../scripts/toolkit-skill.mjs")) as unknown as Mod;

/** A pretend Claude client that records every call (and the lock at the moment of each call). */
function fakeClient(lock: Lock, { fail = false } = {}) {
  const calls: { what: string; lockId?: string; files?: Upload[]; args?: unknown[] }[] = [];
  let versions = 0;
  const files = (list: File[]) => list.map((f) => ({ name: f.name, size: f.size }));
  const client = {
    skills: {
      create: async (params: { display_name?: string; files: File[] }) => {
        calls.push({ what: "skills.create", lockId: lock.toolkit?.id, files: files(params.files), args: [params.display_name] });
        if (fail) throw new Error("401 invalid x-api-key");
        versions += 1;
        return { id: "skill_1", latest_version_id: `skillver_${versions}`, display_name: params.display_name };
      },
      versions: {
        create: async (skillId: string, params: { files: File[] }) => {
          calls.push({ what: "versions.create", lockId: lock.toolkit?.id, files: files(params.files), args: [skillId] });
          if (fail) throw new Error("network down");
          versions += 1;
          return { id: `skillver_${versions}`, skill_id: skillId };
        },
      },
    },
  };
  return { client, calls };
}

test("first run creates the skill and saves its id before anything else", async () => {
  const { syncToolkit } = await load();
  const lock: Lock = {};
  const saves: Lock[] = [];
  const { client, calls } = fakeClient(lock);
  const result = await syncToolkit(client, lock, { save: () => saves.push(structuredClone(lock)), log: () => {} });
  assert.deepEqual(calls.map((c) => c.what), ["skills.create"]);
  assert.equal(result.id, "skill_1");
  assert.equal(result.version, "skillver_1");
  assert.match(result.hash, /^[0-9a-f]{16}$/);
  assert.equal(saves[0]?.toolkit?.id, "skill_1", "the id is saved straight after the skill is created");
  assert.deepEqual(lock.toolkit, result);
});

test("same files reuse the pinned version", async () => {
  const { syncToolkit } = await load();
  const lock: Lock = {};
  const first = fakeClient(lock);
  await syncToolkit(first.client, lock, { save: () => {}, log: () => {} });
  const again = fakeClient(lock);
  const result = await syncToolkit(again.client, lock, { save: () => {}, log: () => {} });
  assert.deepEqual(again.calls, []);
  assert.equal(result.version, "skillver_1");
});

test("changed files add a version to the same skill", async () => {
  const { syncToolkit } = await load();
  const lock: Lock = { toolkit: { id: "skill_1", version: "skillver_1", hash: "0000000000000000" } };
  const { client, calls } = fakeClient(lock);
  const result = await syncToolkit(client, lock, { save: () => {}, log: () => {} });
  assert.deepEqual(calls.map((c) => [c.what, ...(c.args ?? [])]), [["versions.create", "skill_1"]]);
  assert.equal(result.id, "skill_1");
  assert.equal(result.version, "skillver_1");
  assert.notEqual(result.hash, "0000000000000000");
});

test("an upload error stops with a clear message", async () => {
  const { syncToolkit } = await load();
  for (const lock of [{}, { toolkit: { id: "skill_1", version: "v", hash: "0000000000000000" } }] as Lock[]) {
    const { client } = fakeClient(lock, { fail: true });
    await assert.rejects(syncToolkit(client, lock, { save: () => {}, log: () => {} }), /Couldn't upload the Baba toolkit: /);
  }
});

test("files keep the skill folder in their names (and leave out Python's cache)", async () => {
  const { toolkitFiles, toolkitHash } = await load();
  const copy = mkdtempSync(join(tmpdir(), "kit-"));
  cpSync(join(ROOT, "baba/toolkit"), copy, { recursive: true });
  writeFileSync(join(copy, "scripts/stray.pyc"), "x");
  const files = toolkitFiles(copy);
  assert.ok(files.length >= 2);
  for (const f of files) assert.match(f.name, /^baba-toolkit\/[^/]/);
  assert.ok(files.some((f) => f.name === "baba-toolkit/SKILL.md"));
  assert.ok(!files.some((f) => /pyc|__pycache__/.test(f.name)), "cache files are uploaded");

  const test = toolkitFiles(copy, "baba-toolkit-test");
  for (const f of test) assert.match(f.name, /^baba-toolkit-test\//);
  const skill = test.find((f) => f.name.endsWith("/SKILL.md"))!.data.toString("utf8");
  assert.match(skill, /^name: baba-toolkit-test$/m);
  assert.notEqual(toolkitHash(test), toolkitHash(files));
});

test("withToolkit adds the skill once and keeps any other skills", async () => {
  const { withToolkit } = (await import("../../baba/team.mjs")) as unknown as {
    withToolkit: (config: Record<string, unknown>, toolkit: { id: string; version: string }) => { skills: unknown[] };
  };
  const toolkit = { id: "skill_1", version: "skillver_2" };
  const other = { type: "anthropic", skill_id: "xlsx" };
  const once = withToolkit({ name: "Writer", skills: [other] }, toolkit);
  const twice = withToolkit(once, { id: "skill_1", version: "skillver_3" });
  assert.deepEqual(twice.skills, [other, { type: "custom", skill_id: "skill_1", version: "skillver_3" }]);
  assert.deepEqual(withToolkit({ name: "Writer" }, toolkit).skills, [{ type: "custom", skill_id: "skill_1", version: "skillver_2" }]);
});

test("check-toolkit passes only on the known ratio", async () => {
  const { judge } = (await import("../../scripts/check-toolkit.mjs")) as unknown as { judge: (text: string) => boolean };
  // #767676 on white is 4.54:1, the lightest grey that passes WCAG AA for normal text
  assert.equal(judge("RESULT: 0 problems, 0 checks. Ratio 4.54:1"), true);
  assert.equal(judge("The ratio is 4.54:1."), true);
  assert.equal(judge("I couldn't find the baba-toolkit skill."), false);
  assert.equal(judge("RESULT: 0 problems, 0 checks. Ratio 4.5:1"), false);
  assert.equal(judge("ratio 14.54:1"), false);
  assert.equal(judge(""), false);
});

type Event = Record<string, unknown> & { type: string };

/** A pretend Claude client for one session: replays events, records what was sent, and stops on its timer. */
function fakeSessions(events: Event[], { cost = "7", hang = false } = {}) {
  const calls: { what: string; args: unknown[] }[] = [];
  const client = {
    beta: {
      sessions: {
        create: async (params: unknown) => {
          calls.push({ what: "create", args: [params] });
          return { id: "sesn_1" };
        },
        retrieve: async (id: string) => {
          calls.push({ what: "retrieve", args: [id] });
          return { id, usage: { list_cost: { amount: cost, currency: "USD" } } };
        },
        archive: async (id: string) => {
          calls.push({ what: "archive", args: [id] });
          return { id };
        },
        events: {
          send: async (id: string, body: unknown) => {
            calls.push({ what: "send", args: [id, body] });
          },
          stream: async (_id: string, _params: unknown, opts: { signal?: AbortSignal }) =>
            (async function* () {
              for (const event of events) yield event;
              if (hang) {
                await new Promise((_, reject) => opts.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
              }
            })(),
        },
      },
    },
  };
  return { client, calls };
}

test("runSession follows one turn: commands, reads, text, approvals, cost, archived", async () => {
  const { runSession } = (await import("../../scripts/lib/run-session.mjs")) as unknown as {
    runSession: (client: unknown, opts: Record<string, unknown>) => Promise<{ text: string; commands: string[]; reads: string[]; runs: { command: string; output: string }[]; costUsd: number | null; sessionId: string }>;
  };
  const { client, calls } = fakeSessions([
    { type: "agent.tool_use", id: "tu_1", name: "read", input: { file_path: "/skills/baba-toolkit/SKILL.md" } },
    { type: "agent.tool_use", id: "tu_2", name: "bash", input: { command: "python3 scripts/check_contrast.py '#767676 on #ffffff'" }, evaluated_permission: "ask" },
    { type: "session.status_idle", stop_reason: { type: "requires_action", event_ids: ["tu_2"] } },
    { type: "agent.tool_result", tool_use_id: "tu_2", content: [{ type: "text", text: "OK: #767676 on #ffffff is 4.54:1\nRESULT: 0 problems, 0 checks" }] },
    { type: "agent.tool_result", tool_use_id: "tu_1", content: [{ type: "text", text: "---\nname: baba-toolkit" }] },
    { type: "agent.message", content: [{ type: "text", text: "RESULT: 0 problems, 0 checks." }, { type: "text", text: "Ratio 4.54:1" }] },
    { type: "session.status_idle", stop_reason: { type: "end_turn" } },
    { type: "agent.message", content: [{ type: "text", text: "never read: the turn had ended" }] },
  ]);
  const out = await runSession(client, { agent: "agent_w", environmentId: "env_1", message: "check it", budgetUsd: 0.2, timeoutMs: 5000 });
  assert.deepEqual(out.commands, ["python3 scripts/check_contrast.py '#767676 on #ffffff'"]);
  assert.deepEqual(out.reads, ["/skills/baba-toolkit/SKILL.md"]);
  // Each bash command with what it printed (where the toolkit's RESULT lines are)
  assert.deepEqual(out.runs, [{ command: "python3 scripts/check_contrast.py '#767676 on #ffffff'", output: "OK: #767676 on #ffffff is 4.54:1\nRESULT: 0 problems, 0 checks" }]);
  assert.equal(out.text, "RESULT: 0 problems, 0 checks.\nRatio 4.54:1");
  assert.equal(out.costUsd, 0.07); // list_cost is in cents
  assert.equal(out.sessionId, "sesn_1");
  const create = calls.find((c) => c.what === "create")!.args[0] as Record<string, unknown>;
  assert.deepEqual(create.budget, { type: "limit", max_list_cost: { amount: "20", currency: "USD" } }); // $0.20 in cents
  assert.equal(create.agent, "agent_w");
  assert.equal(create.environment_id, "env_1");
  const sent = calls.filter((c) => c.what === "send").map((c) => c.args[1]);
  assert.deepEqual(sent[0], { events: [{ type: "user.message", content: [{ type: "text", text: "check it" }] }] });
  assert.deepEqual(sent[1], { events: [{ type: "user.tool_confirmation", tool_use_id: "tu_2", result: "allow" }] });
  assert.equal(calls.at(-1)!.what, "archive");
});

test("runSession stops at its time limit and still archives the session", async () => {
  const { runSession } = (await import("../../scripts/lib/run-session.mjs")) as unknown as {
    runSession: (client: unknown, opts: Record<string, unknown>) => Promise<{ text: string; costUsd: number | null }>;
  };
  const { client, calls } = fakeSessions([{ type: "agent.message", content: [{ type: "text", text: "working on it" }] }], { hang: true });
  const started = Date.now();
  const out = await runSession(client, { agent: "agent_w", environmentId: "env_1", message: "check it", budgetUsd: 0.2, timeoutMs: 200 });
  assert.ok(Date.now() - started < 3000, "didn't stop at the time limit");
  assert.equal(out.text, "working on it");
  assert.equal(out.costUsd, 0.07);
  assert.ok(calls.some((c) => c.what === "archive"), "the session wasn't archived");
});
