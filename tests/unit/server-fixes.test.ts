import assert from "node:assert/strict";
import { test } from "node:test";
import { pickPlan } from "../../src/lib/billing/stripe";
import { lastSlot, nextSlot, safeTimeZone } from "../../src/lib/schedule";

test("an unknown time zone falls back to UTC instead of breaking scheduled workflows", () => {
  assert.equal(safeTimeZone("Europe/London"), "Europe/London");
  assert.equal(safeTimeZone("Mars/Olympus_Mons"), "UTC");
  assert.equal(safeTimeZone(""), "UTC");
  assert.equal(safeTimeZone(null), "UTC");
  const now = Date.parse("2026-12-08T10:00:00Z");
  const daily = { frequency: "daily" as const, dayOfWeek: null, timeOfDay: "09:00" };
  // Same answers as UTC, no exception
  assert.equal(lastSlot(daily, "Mars/Olympus_Mons", now), lastSlot(daily, "UTC", now));
  assert.equal(nextSlot(daily, "Not a zone", now), Date.parse("2026-12-09T09:00:00Z"));
});

test("a Stripe price finds its plan, even when old data has two plans with it", () => {
  const a = { id: "a", active: false };
  const b = { id: "b", active: true };
  const c = { id: "c", active: true };
  assert.equal(pickPlan([], "a"), null);
  assert.equal(pickPlan([a], undefined), a);
  // The active one wins over a switched-off copy
  assert.equal(pickPlan([a, b], undefined), b);
  // Of two active ones, the one the subscription was bought as
  assert.equal(pickPlan([b, c], "c"), c);
  // Never none when there are matches
  assert.equal(pickPlan([a, { id: "d", active: false }], undefined), a);
});
