import assert from "node:assert/strict";
import { test } from "node:test";
import { rateLimitedShared, type RateLimitDb } from "../../src/lib/rate-limit";

const answers = (data: number | null, error: { message: string } | null = null): RateLimitDb & { calls: unknown[] } => {
  const calls: unknown[] = [];
  return { calls, rpc: async (_fn, args) => (calls.push(args), { data, error }) };
};

test("uses the database's answer: 0 means allowed", async () => {
  const db = answers(0);
  assert.equal(await rateLimitedShared("t:ok", 5, 60_000, db), null);
  assert.deepEqual(db.calls[0], { p_key: "t:ok", p_max: 5, p_window_seconds: 60 });
});

test("uses the database's answer: seconds to wait when over the limit", async () => {
  assert.equal(await rateLimitedShared("t:wait", 5, 60_000, answers(42)), 42);
});

test("falls back to this server's memory when the database errors (never blocks on its own)", async () => {
  const db = answers(null, { message: "function rate_limit_hit does not exist" });
  const original = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await rateLimitedShared("t:fallback", 2, 60_000, db), null);
    assert.equal(await rateLimitedShared("t:fallback", 2, 60_000, db), null);
    // The memory limit still applies
    assert.ok(((await rateLimitedShared("t:fallback", 2, 60_000, db)) ?? 0) > 0);
  } finally {
    console.warn = original;
  }
});

test("falls back when the database doesn't answer in time", async () => {
  const slow: RateLimitDb = { rpc: () => new Promise(() => {}) };
  const original = console.warn;
  console.warn = () => {};
  try {
    const started = Date.now();
    assert.equal(await rateLimitedShared("t:slow", 5, 60_000, slow), null);
    assert.ok(Date.now() - started < 3_000);
  } finally {
    console.warn = original;
  }
});

test("long keys are cut to what the database accepts", async () => {
  const db = answers(0);
  await rateLimitedShared("k".repeat(1000), 5, 60_000, db);
  assert.equal((db.calls[0] as { p_key: string }).p_key.length, 300);
});
