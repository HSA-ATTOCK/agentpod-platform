import assert from "node:assert/strict";
import { test } from "node:test";
import { spendAlertLevel, spendAlertTitle } from "../../src/lib/platform/spend-levels";
import { spendAlertEmail } from "../../src/lib/email/templates";

test("spendAlertLevel: 50, 80 and 100 percent of the monthly limit", () => {
  assert.equal(spendAlertLevel(0, 1000), 0);
  assert.equal(spendAlertLevel(499, 1000), 0);
  assert.equal(spendAlertLevel(500, 1000), 50);
  assert.equal(spendAlertLevel(799, 1000), 50);
  assert.equal(spendAlertLevel(800, 1000), 80);
  assert.equal(spendAlertLevel(999, 1000), 80);
  assert.equal(spendAlertLevel(1000, 1000), 100);
  assert.equal(spendAlertLevel(5000, 1000), 100);
  // No limit set: no alerts
  assert.equal(spendAlertLevel(5000, 0), 0);
});

test("spendAlertTitle words each level", () => {
  assert.equal(spendAlertTitle(50), "Half of the monthly limit used");
  assert.equal(spendAlertTitle(80), "80% of the monthly limit used");
  assert.equal(spendAlertTitle(100), "Monthly spending limit reached");
});

test("spendAlertEmail: a calm heads-up at 50%", () => {
  const half = spendAlertEmail({ to: "e2e-x@baba.test", workspaceName: "Cafe", percent: 50, spent: "$25.00", limit: "$50.00", url: "https://x/usage" });
  assert.equal(half.subject, "Cafe has used half of its monthly Baba limit");
  assert.match(half.html, /Heads-up: half of this month&#39;s limit is used|Heads-up: half of this month's limit is used/);
  assert.match(half.text, /Tasks keep running until the limit is reached/);
  const eighty = spendAlertEmail({ to: "e2e-x@baba.test", workspaceName: "Cafe", percent: 80, spent: "$40.00", limit: "$50.00", url: "https://x/usage" });
  assert.equal(eighty.subject, "Cafe has used 80% of its monthly Baba limit");
  const full = spendAlertEmail({ to: "e2e-x@baba.test", workspaceName: "Cafe", percent: 100, spent: "$50.00", limit: "$50.00", url: "https://x/usage" });
  assert.match(full.text, /New tasks are paused/);
});
