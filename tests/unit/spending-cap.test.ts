/** The spending cap per conversation: the platform admin's per-workspace limit, and raising it for older chats. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { customRunCapCents, raiseSessionBudget } from "../../src/lib/baba/session-budget";
import { platformLimits, stricter } from "../../src/lib/platform/limits";

function fakeDb(rows: { workspace_limits?: object | null; subscription_plans?: object | null; platform_settings?: object | null }) {
  return {
    from(table: keyof typeof rows) {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: rows[table] ?? null }),
      };
      return query;
    },
  };
}

test("the platform admin's per-workspace cap wins over the plan's", async () => {
  const plan = { name: "Starter", task_cap_usd: 5, monthly_limit_usd: 50 };
  const withOverride = await platformLimits(fakeDb({ workspace_limits: { plan_id: "p", task_cap_usd: 10 }, subscription_plans: plan }), "w");
  assert.equal(withOverride.taskCapUsd, 10);
  const planOnly = await platformLimits(fakeDb({ workspace_limits: { plan_id: "p", task_cap_usd: null }, subscription_plans: plan }), "w");
  assert.equal(planOnly.taskCapUsd, 5);
  const noPlan = await platformLimits(fakeDb({ workspace_limits: null, platform_settings: { default_task_cap_usd: 2 } }), "w");
  assert.equal(noPlan.taskCapUsd, 2);
});

test("the lower of the workspace's own cap and the platform's applies", () => {
  assert.equal(stricter(10, 5), 5); // the reported case: set $10, the platform allows $5
  assert.equal(stricter(10, 25), 10);
  assert.equal(stricter(10, null), 10);
});

function fakeSessions(budgetCents: number | null) {
  const updates: string[] = [];
  return {
    updates,
    retrieve: async () => ({ budget: budgetCents === null ? null : { max_list_cost: { amount: String(budgetCents) } } }),
    update: async (_id: string, body: { budget: { max_list_cost: { amount: string } } }) => {
      updates.push(body.budget.max_list_cost.amount);
      return {};
    },
  };
}

test("an older chat's budget is raised to the new cap", async () => {
  const sessions = fakeSessions(500);
  assert.equal(await raiseSessionBudget(sessions, "s", 1000, 500), 1000);
  assert.deepEqual(sessions.updates, ["1000"]);
});

test("a budget is never lowered, and isn't touched when already high enough", async () => {
  const higher = fakeSessions(1500); // e.g. given more with Continue
  assert.equal(await raiseSessionBudget(higher, "s", 1000, null), null);
  assert.deepEqual(higher.updates, []);
  const known = fakeSessions(500);
  assert.equal(await raiseSessionBudget(known, "s", 1000, 1200), null); // the saved cap says it's fine: Claude isn't even asked
  assert.deepEqual(known.updates, []);
  const uncapped = fakeSessions(null);
  assert.equal(await raiseSessionBudget(uncapped, "s", 1000, null), null);
  assert.deepEqual(uncapped.updates, []);
});

test("a custom-agent run never spends more than the conversation has left", () => {
  const base = { agentMaxCents: 500, conversationCapCents: 1000, sessionCapCents: 1000, sessionSpentCents: 0, earlierRunsCents: 0 };
  // Plenty left: the agent's own limit
  assert.equal(customRunCapCents(base), 500);
  // Baba already spent $8 of $10: only $2 left
  assert.equal(customRunCapCents({ ...base, sessionSpentCents: 800 }), 200);
  // Earlier custom-agent runs count too (they run outside Baba's session budget)
  assert.equal(customRunCapCents({ ...base, sessionSpentCents: 600, earlierRunsCents: 350 }), 50);
  // Nothing left (or already over): 0, so the run doesn't start
  assert.equal(customRunCapCents({ ...base, sessionSpentCents: 1000 }), 0);
  assert.equal(customRunCapCents({ ...base, sessionSpentCents: 900, earlierRunsCents: 300 }), 0);
  // After Continue the session's budget is higher: what's left of it counts, never above the workspace cap
  assert.equal(customRunCapCents({ ...base, agentMaxCents: 5000, sessionCapCents: 3000, sessionSpentCents: 1500 }), 1000);
  // A session without a budget: the workspace's cap per conversation is used instead
  assert.equal(customRunCapCents({ ...base, sessionCapCents: null, sessionSpentCents: 700 }), 300);
});
