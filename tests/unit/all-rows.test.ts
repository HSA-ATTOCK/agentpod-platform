import assert from "node:assert/strict";
import { test } from "node:test";
import { allRows } from "../../src/lib/data/all-rows";

test("reads every page, not just the first 1,000 rows", async () => {
  const total = 2_345;
  const calls: [number, number][] = [];
  const rows = await allRows(async (from, to) => {
    calls.push([from, to]);
    return { data: Array.from({ length: Math.max(0, Math.min(to, total - 1) - from + 1) }, (_, i) => from + i), error: null };
  });
  assert.equal(rows.length, total);
  assert.deepEqual(calls, [[0, 999], [1000, 1999], [2000, 2999]]);
});

test("stops on an error instead of returning a total that's too low", async () => {
  await assert.rejects(allRows(async () => ({ data: null, error: { message: "boom" } })), /boom/);
});
