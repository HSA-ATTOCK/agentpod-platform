import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { nextDeployNotice, type DeployState } from "../../src/lib/platform/deploy-check-core";

const HOUR = 3_600_000;
const NOW = Date.parse("2027-01-10T12:00:00Z");
const fine: DeployState = { version: "6784cc8abcde", missingUpdates: [], instructions: "current" };
const missing = [
  { file: "20270108090000_monthly_reports.sql", missingTables: ["monthly_reports"] },
  { file: "20270111090000_bookings.sql", missingTables: ["booking_pages", "bookings"] },
];

test("nothing to say when the deploy is complete and nothing was reminded", () => {
  assert.equal(nextDeployNotice(fine, null, NOW), null);
});

test("missing database updates: the exact files, in order, and where to run them", () => {
  const notice = nextDeployNotice({ ...fine, missingUpdates: missing }, null, NOW);
  assert.ok(notice);
  assert.equal(notice.kind, "reminder");
  assert.match(notice.title, /1 step left/);
  assert.match(notice.message, /6784cc8/);
  assert.ok(notice.message.indexOf("20270108090000_monthly_reports.sql") < notice.message.indexOf("20270111090000_bookings.sql"));
  assert.match(notice.message, /Supabase → SQL Editor/);
  assert.doesNotMatch(notice.message, /baba:setup/);
});

test("older or unknown agent instructions: run npm run baba:setup", () => {
  for (const instructions of ["older", "unknown", "not-set-up"] as const) {
    const notice = nextDeployNotice({ ...fine, instructions }, null, NOW);
    assert.ok(notice, instructions);
    assert.match(notice.message, /npm run baba:setup/);
    assert.doesNotMatch(notice.message, /SQL Editor/);
  }
});

test("both missing: two numbered steps, database first", () => {
  const notice = nextDeployNotice({ ...fine, missingUpdates: missing, instructions: "older" }, null, NOW);
  assert.ok(notice);
  assert.match(notice.title, /2 steps left/);
  assert.ok(notice.message.indexOf("1. ") < notice.message.indexOf("SQL Editor"));
  assert.ok(notice.message.indexOf("2. ") < notice.message.indexOf("baba:setup"));
});

test("Claude couldn't be asked: no reminder about the instructions (that's a passing problem)", () => {
  assert.equal(nextDeployNotice({ ...fine, instructions: "unreadable" }, null, NOW), null);
});

test("the same reminder isn't repeated within a day, then comes back if still not done", () => {
  const state: DeployState = { ...fine, missingUpdates: missing };
  const first = nextDeployNotice(state, null, NOW);
  assert.ok(first);
  const last = { kind: "reminder" as const, key: first.key, at: NOW };
  assert.equal(nextDeployNotice(state, last, NOW + 23 * HOUR), null);
  assert.ok(nextDeployNotice(state, last, NOW + 24 * HOUR));
});

test("a new deploy or a change in what's missing reminds straight away", () => {
  const state: DeployState = { ...fine, missingUpdates: missing };
  const first = nextDeployNotice(state, null, NOW)!;
  const last = { kind: "reminder" as const, key: first.key, at: NOW };
  assert.ok(nextDeployNotice({ ...state, version: "aaaaaaa11111" }, last, NOW + HOUR));
  assert.ok(nextDeployNotice({ ...state, missingUpdates: missing.slice(1) }, last, NOW + HOUR));
  assert.ok(nextDeployNotice({ ...state, instructions: "older" }, last, NOW + HOUR));
});

test("once everything is done after a reminder: one 'all set' note, then quiet", () => {
  const first = nextDeployNotice({ ...fine, missingUpdates: missing }, null, NOW)!;
  const ready = nextDeployNotice(fine, { kind: "reminder", key: first.key, at: NOW }, NOW + HOUR);
  assert.ok(ready);
  assert.equal(ready.kind, "ready");
  assert.match(ready.title, /all set/i);
  assert.equal(nextDeployNotice(fine, { kind: "ready", key: ready.key, at: NOW + HOUR }, NOW + 30 * HOUR), null);
});

test("a build without a version (local) still reminds, without naming a version", () => {
  const notice = nextDeployNotice({ ...fine, version: null, instructions: "older" }, null, NOW);
  assert.ok(notice);
  assert.match(notice.message, /This version/);
});

test("the scheduler runs the check, and admins get it by bell, phone and email", () => {
  const root = join(__dirname, "..", "..");
  const scheduler = readFileSync(join(root, "src", "lib", "workflows", "scheduler.ts"), "utf8");
  assert.match(scheduler, /checkAfterDeploy\(\)/);
  const server = readFileSync(join(root, "src", "lib", "platform", "deploy-check.ts"), "utf8");
  assert.match(server, /platformAdmins\(\)/);
  assert.match(server, /notifyInApp\(/);
  assert.match(server, /sendEmail\(/);
  assert.match(server, /nextDeployNotice\(/);
  // Remembered in the audit log, so restarts and other servers don't send it again
  assert.match(server, /"platform\.deploy_notice"/);
});
