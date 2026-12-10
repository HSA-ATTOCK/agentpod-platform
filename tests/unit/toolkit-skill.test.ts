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
