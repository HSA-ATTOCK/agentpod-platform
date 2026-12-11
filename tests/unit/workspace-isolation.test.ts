import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { AppContext } from "../../src/lib/data/context";
import { listFiles, listTasks } from "../../src/lib/data/pages";

/**
 * Each workspace's data stays in that workspace. Found by the access review of 2026-12-11: a member
 * of workspace A could add a file row in A that points at a chat or task of workspace B (the insert
 * rule only checked the file's own workspace), and Baba's file list then showed B's chat title.
 */

const DIR = join(process.cwd(), "supabase/migrations");
const migrations = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

/** The newest definition of a policy (the one in force once every migration has run). */
function latestPolicy(name: string) {
  let latest = "";
  for (const file of migrations) {
    const sql = readFileSync(join(DIR, file), "utf8");
    const start = sql.lastIndexOf(`create policy "${name}"`);
    if (start >= 0) latest = sql.slice(start, sql.indexOf(";", start));
  }
  return latest.replace(/\s+/g, " ");
}

test("a file row can only point at a chat and a task of its own workspace", () => {
  const policy = latestPolicy("files: contributors create");
  assert.match(policy, /conversation_id is null or exists \( ?select 1 from public\.conversations c where c\.id = conversation_id and c\.workspace_id = files\.workspace_id ?\)/, policy);
  assert.match(policy, /task_id is null or exists \( ?select 1 from public\.tasks t where t\.id = task_id and t\.workspace_id = files\.workspace_id ?\)/, policy);
  assert.match(policy, /has_workspace_role\(workspace_id/, "still only contributors of the workspace");
});

/** A stand-in for the database that returns the given rows for any query. */
function fakeDb(rows: unknown[]) {
  const query = {
    select: () => query,
    eq: () => query,
    gte: () => query,
    order: () => query,
    limit: () => query,
    then: (done: (value: { data: unknown[]; error: null }) => void) => done({ data: rows, error: null }),
  };
  return { from: () => query } as unknown as AppContext["supabase"];
}
const ctx = (rows: unknown[]) => ({ supabase: fakeDb(rows), workspace: { id: "ws-a" } }) as unknown as AppContext;
const file = (id: string, workspace: string) => ({ id, claude_file_id: `file_${id}`, name: `${id}.pdf`, kind: "document", size_bytes: 10, created_at: "2026-12-11T10:00:00Z", conversation_id: `chat-${workspace}`, workspace_id: workspace });

test("the file list never shows another workspace's chat title or a link into it", async () => {
  const [own, planted] = await listFiles(
    ctx([
      { ...file("a", "ws-a"), conversations: { title: "Our menu", workspace_id: "ws-a" } },
      { ...file("b", "ws-a"), conversation_id: "chat-ws-b", conversations: { title: "B's private plans", workspace_id: "ws-b" } },
    ]),
  );
  assert.equal(own.conversationTitle, "Our menu");
  assert.ok(own.downloadUrl);
  assert.equal(planted.conversationTitle, null);
  assert.equal(planted.conversationId, null);
  assert.equal(planted.downloadUrl, null);
});

test("a task's file list leaves out files of another workspace", async () => {
  const [task] = await listTasks(
    ctx([{ id: "t1", request: "Menu", status: "succeeded", agents: [], error: null, cost_cents: 1, cap_cents: null, started_at: "2026-12-11T10:00:00Z", finished_at: null, conversation_id: "chat-ws-a", steps: [], files: [file("a", "ws-a"), file("b", "ws-b")] }]),
  );
  assert.deepEqual(task.files.map((f) => f.name), ["a.pdf"]);
});
