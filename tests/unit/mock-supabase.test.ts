import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

// The stand-in database (tests/fixtures/mock-supabase) that the browser checks and the live website
// test run the app against: it must answer like the real one where the app depends on it

const SERVER = fileURLToPath(new URL("../fixtures/mock-supabase/server.cjs", import.meta.url));
const port = 56000 + Math.floor(Math.random() * 2000);
const base = `http://127.0.0.1:${port}/rest/v1`;
let mock: ChildProcess;

before(async () => {
  mock = spawn(process.execPath, [SERVER], { env: { NODE_ENV: "test", PATH: process.env.PATH, MOCK_PORT: String(port), STORE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the stand-in didn't start")), 10_000);
    mock.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes(`on ${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    mock.on("exit", (code) => reject(new Error(`the stand-in stopped (${code})`)));
  });
});
after(() => {
  mock?.kill();
});

test("a chat's messages come back in the order they were saved, past position 9", async () => {
  const conversation = randomUUID();
  const ids = Array.from({ length: 12 }, (_, i) => `m${i + 1}`);
  // Saved one by one, as the app saves a chat while it runs
  for (const id of ids) {
    const response = await fetch(`${base}/conversation_items?on_conflict=conversation_id,client_id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify([{ conversation_id: conversation, client_id: id, type: "user", data: { id } }]),
    });
    assert.ok(response.ok, `saving ${id} answered ${response.status}`);
  }
  const rows = (await (await fetch(`${base}/conversation_items?select=client_id,position&conversation_id=eq.${conversation}&order=position.asc`)).json()) as { client_id: string; position: number }[];
  assert.deepEqual(
    rows.map((r) => r.client_id),
    ids,
  );
  const newestFirst = (await (await fetch(`${base}/conversation_items?select=client_id&conversation_id=eq.${conversation}&order=position.desc`)).json()) as { client_id: string }[];
  assert.deepEqual(
    newestFirst.map((r) => r.client_id),
    [...ids].reverse(),
  );
});

test("dates still sort as before", async () => {
  const rows = (await (await fetch(`${base}/conversations?select=updated_at&order=updated_at.desc`)).json()) as { updated_at: string }[];
  assert.ok(rows.length > 1);
  const times = rows.map((r) => Date.parse(r.updated_at));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
});
