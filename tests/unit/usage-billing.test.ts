import assert from "node:assert/strict";
import { test } from "node:test";
import { nextUsageReport, usageChargeCents, usagePeriods } from "../../src/lib/billing/usage-billing-core";

test("usage charge: AI cost above what the plan includes, plus the margin, rounded down to whole cents", () => {
  assert.equal(usageChargeCents({ costCents: 1000, markupPercent: 30, includedCents: 0 }), 1300);
  assert.equal(usageChargeCents({ costCents: 1000, markupPercent: 30, includedCents: 400 }), 780, "only the part above the included amount is charged");
  assert.equal(usageChargeCents({ costCents: 300, markupPercent: 30, includedCents: 400 }), 0, "within the included amount: nothing");
  assert.equal(usageChargeCents({ costCents: 10.99, markupPercent: 0, includedCents: 0 }), 10, "never rounded up");
  assert.equal(usageChargeCents({ costCents: 0.6, markupPercent: 100, includedCents: 0 }), 1);
  assert.equal(usageChargeCents({ costCents: 1000, markupPercent: -50, includedCents: 0 }), 1000, "a negative margin is treated as none");
  assert.equal(usageChargeCents({ costCents: Number.NaN, markupPercent: 30, includedCents: 0 }), 0);
});

test("usage report: only the increase is sent, with an id that is the same every time for the same step", () => {
  const start = "2027-01-01T00:00:00.000Z";
  assert.equal(nextUsageReport({ workspaceId: "ws1", periodStart: start, targetCents: 500, reportedCents: 500 }), null);
  assert.equal(nextUsageReport({ workspaceId: "ws1", periodStart: start, targetCents: 400, reportedCents: 500 }), null, "a lower total is never sent back");
  const r = nextUsageReport({ workspaceId: "ws1", periodStart: start, targetCents: 750, reportedCents: 500 });
  assert.deepEqual(r, { fromCents: 500, toCents: 750, deltaCents: 250, identifier: "baba-usage-ws1-1798761600-500" });
  assert.equal(nextUsageReport({ workspaceId: "ws1", periodStart: start, targetCents: 900, reportedCents: 500 })?.identifier, r!.identifier, "same starting point, same id: Stripe counts it once");
  assert.notEqual(nextUsageReport({ workspaceId: "ws2", periodStart: start, targetCents: 750, reportedCents: 500 })?.identifier, r!.identifier);
});

test("usage periods: the current period, plus the one that just ended while Stripe still accepts usage for it", () => {
  const now = new Date("2027-02-01T00:30:00Z");
  const current = { start: "2027-02-01T00:00:00Z", end: "2027-03-01T00:00:00Z" };
  const previous = { start: "2027-01-01T00:00:00Z", end: "2027-02-01T00:00:00Z" };
  const both = usagePeriods(current, previous, now);
  assert.deepEqual(
    both.map((p) => [p.start, p.end, p.timestamp]),
    [
      ["2027-01-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z", Date.parse("2027-02-01T00:00:00Z") / 1000 - 1],
      ["2027-02-01T00:00:00.000Z", "2027-03-01T00:00:00.000Z", Date.parse("2027-02-01T00:30:00Z") / 1000],
    ],
  );
  assert.equal(usagePeriods(current, previous, new Date("2027-02-01T00:55:00Z")).length, 1, "after 50 minutes the old period is closed");
  assert.equal(usagePeriods(current, null, now).length, 1);
  assert.equal(usagePeriods(current, current, now).length, 1, "the current period isn't counted twice");
  assert.deepEqual(usagePeriods(null, previous, now), [], "no current period: nothing to report");
});
