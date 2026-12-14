import assert from "node:assert/strict";
import { test } from "node:test";
import { aiState, dayBars, isNoticeLevel, overallStatus, uptimePercent } from "../../src/lib/platform/status-core";

test("AI work: degraded when most recent work failed, otherwise operational", () => {
  assert.equal(aiState([]).state, "operational");
  assert.equal(aiState(["succeeded", "failed", "failed"]).state, "operational", "too few to judge");
  assert.equal(aiState(["failed", "failed", "failed", "succeeded", "failed"]).state, "degraded");
  assert.equal(aiState(["failed", "failed", "failed", "failed", "failed", "failed"]).state, "outage");
  assert.equal(aiState(["succeeded", "succeeded", "failed", "succeeded", "failed"]).state, "operational");
  assert.equal(aiState(["cancelled", "cancelled", "cancelled", "cancelled", "cancelled"]).state, "operational", "stopped by people isn't a failure");
  assert.equal(aiState(["failed", "failed", "failed", "cancelled", "cancelled"]).state, "operational", "stopped work isn't counted at all (3 finished is too few)");
});

test("overall: maintenance wins, then the worst of components and open notices", () => {
  const ok = [{ name: "Database", state: "operational" as const }];
  assert.equal(overallStatus(ok, [], null).state, "operational");
  assert.match(overallStatus(ok, [], null).label, /All systems working/);
  assert.equal(overallStatus([...ok, { name: "AI work", state: "degraded" as const }], [], null).state, "degraded");
  assert.equal(overallStatus(ok, [{ level: "outage" }], null).state, "outage");
  assert.equal(overallStatus(ok, [{ level: "info" }], null).state, "operational", "an info notice doesn't change the status");
  const m = overallStatus([{ name: "Database", state: "outage" as const }], [], "Back at 3pm");
  assert.equal(m.state, "maintenance");
  assert.match(m.label, /maintenance/i);
});

test("uptime: failed checks against all checks, to one decimal (no checks: null)", () => {
  assert.equal(uptimePercent([]), null);
  assert.equal(uptimePercent([{ checks: 288, failures: 0 }]), 100);
  assert.equal(uptimePercent([{ checks: 288, failures: 3 }, { checks: 288, failures: 0 }]), 99.4, "rounded down, never overstated");
});

test("day bars: 30 days ending today, oldest first, empty days marked as no data", () => {
  const bars = dayBars([{ day: "2027-01-20", checks: 100, failures: 0 }, { day: "2027-01-19", checks: 100, failures: 10 }, { day: "2026-12-01", checks: 5, failures: 5 }], "2027-01-20", 30);
  assert.equal(bars.length, 30);
  assert.equal(bars[0].day, "2026-12-22");
  assert.equal(bars[29].day, "2027-01-20");
  assert.equal(bars[29].state, "operational");
  assert.equal(bars[28].state, "degraded");
  assert.equal(bars[27].state, "none");
  assert.equal(dayBars([{ day: "2027-01-20", checks: 10, failures: 6 }], "2027-01-20", 1)[0].state, "outage");
});

test("notice levels", () => {
  assert.ok(isNoticeLevel("outage"));
  assert.ok(!isNoticeLevel("whatever"));
});
