import assert from "node:assert/strict";
import { test } from "node:test";
import { platformLimits } from "../../src/lib/platform/limits";
import { rateLimited } from "../../src/lib/rate-limit";
import { cleanFormFields } from "../../src/lib/sites/forms";

/** A tiny stand-in for the Supabase client: each table returns one fixed row. */
function fakeDb(rows: Record<string, unknown>) {
  return {
    from: (table: string) => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: rows[table] ?? null }) };
      return q;
    },
  };
}
const settings = { default_monthly_limit_usd: "25", default_task_cap_usd: "2" };

test("platform defaults apply when there's no limits row", async () => {
  const l = await platformLimits(fakeDb({ platform_settings: settings }), "ws");
  assert.equal(l.monthlyLimitUsd, 25);
  assert.equal(l.taskCapUsd, 2);
});

test("platform defaults still apply when a limits row has no plan (e.g. a subscription ended)", async () => {
  const l = await platformLimits(fakeDb({ workspace_limits: { plan_id: null, monthly_limit_usd: null, daily_limit_usd: "5" }, platform_settings: settings }), "ws");
  assert.equal(l.monthlyLimitUsd, 25);
  assert.equal(l.taskCapUsd, 2);
  assert.equal(l.dailyLimitUsd, 5);
});

test("an admin override beats the plan, and the plan beats the defaults", async () => {
  const l = await platformLimits(
    fakeDb({
      workspace_limits: { plan_id: "p", monthly_limit_usd: "80", daily_limit_usd: null },
      subscription_plans: { name: "Pro", monthly_limit_usd: "100", task_cap_usd: "5" },
      platform_settings: settings,
    }),
    "ws",
  );
  assert.equal(l.planName, "Pro");
  assert.equal(l.monthlyLimitUsd, 80);
  assert.equal(l.taskCapUsd, 5);
});

test("rate limiter memory stays bounded under a flood of made-up keys", () => {
  for (let i = 0; i < 25_000; i++) rateLimited(`flood:${i}`, 5, 60_000);
  const size = (globalThis as unknown as { __babaRateLimits: Map<string, number[]> }).__babaRateLimits.size;
  assert.ok(size <= 10_001, `kept ${size} keys`);
  // A real caller is still limited
  for (let i = 0; i < 3; i++) assert.equal(rateLimited("real", 3, 60_000), null);
  assert.ok(rateLimited("real", 3, 60_000));
});

test("form submissions are capped in total size", () => {
  const entries: [string, unknown][] = Array.from({ length: 30 }, (_, i) => [`f${i}`, "x".repeat(2000)]);
  const { data } = cleanFormFields(entries);
  const total = Object.entries(data).reduce((n, [k, v]) => n + k.length + v.length, 0);
  assert.ok(total <= 20_000, `total ${total}`);
  assert.ok(Object.keys(data).length >= 9);
});
