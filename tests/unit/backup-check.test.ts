import assert from "node:assert/strict";
import { test } from "node:test";
import { ageText, compareCounts, judgeSupabaseBackups, restoreDrillState, supabaseProjectRef } from "../../src/lib/platform/backup-check-core";

const NOW = new Date("2027-01-10T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

test("project ref comes from the Supabase address, nothing else", () => {
  assert.equal(supabaseProjectRef("https://dtmttllmqnbsdnawwmfk.supabase.co"), "dtmttllmqnbsdnawwmfk");
  assert.equal(supabaseProjectRef("https://dtmttllmqnbsdnawwmfk.supabase.co/"), "dtmttllmqnbsdnawwmfk");
  assert.equal(supabaseProjectRef("http://127.0.0.1:54321"), null);
  assert.equal(supabaseProjectRef("https://evil.example.com/x.supabase.co"), null);
  assert.equal(supabaseProjectRef("https://a.b.supabase.co"), null, "only <ref>.supabase.co");
  assert.equal(supabaseProjectRef("not a url"), null);
  assert.equal(supabaseProjectRef(undefined), null);
});

test("Supabase backups: a recent finished daily backup passes, an old one or none fails", () => {
  const recent = judgeSupabaseBackups({ pitr_enabled: false, backups: [{ status: "COMPLETED", inserted_at: hoursAgo(50) }, { status: "COMPLETED", inserted_at: hoursAgo(5) }] }, NOW);
  assert.equal(recent.ok, true);
  assert.match(recent.detail, /5 hours ago/);

  const old = judgeSupabaseBackups({ pitr_enabled: false, backups: [{ status: "COMPLETED", inserted_at: hoursAgo(40) }] }, NOW);
  assert.equal(old.ok, false, "more than 36 hours old");
  assert.match(old.detail, /2 days ago|40 hours ago/);

  const unfinished = judgeSupabaseBackups({ pitr_enabled: false, backups: [{ status: "FAILED", inserted_at: hoursAgo(2) }] }, NOW);
  assert.equal(unfinished.ok, false, "a failed backup doesn't count");

  const none = judgeSupabaseBackups({ pitr_enabled: false, backups: [] }, NOW);
  assert.equal(none.ok, false);
  assert.match(none.detail, /Pro plan/);

  const odd = judgeSupabaseBackups({ nonsense: true }, NOW);
  assert.equal(odd.ok, false);

  const future = judgeSupabaseBackups({ backups: [{ status: "COMPLETED", inserted_at: "garbage" }] }, NOW);
  assert.equal(future.ok, false, "unreadable dates don't count");
});

test("Supabase backups: Point-in-Time Recovery passes and says so", () => {
  const pitr = judgeSupabaseBackups({ pitr_enabled: true, backups: [] }, NOW);
  assert.equal(pitr.ok, true);
  assert.match(pitr.detail, /Point-in-Time/);
});

test("data amounts: a big drop since the last check fails, growth and small changes pass", () => {
  const first = compareCounts(null, { workspaces: 10, tasks: 500 });
  assert.equal(first.ok, true);
  assert.match(first.detail, /first check/i);

  const grew = compareCounts({ workspaces: 10, tasks: 500 }, { workspaces: 12, tasks: 800 });
  assert.equal(grew.ok, true);
  assert.deepEqual(grew.drops, []);

  const small = compareCounts({ workspaces: 10, tasks: 500 }, { workspaces: 9, tasks: 497 });
  assert.equal(small.ok, true, "a deleted workspace or a few tasks is normal");

  const lost = compareCounts({ workspaces: 10, tasks: 500 }, { workspaces: 10, tasks: 300 });
  assert.equal(lost.ok, false);
  assert.deepEqual(lost.drops, [{ table: "tasks", before: 500, after: 300 }]);
  assert.match(lost.detail, /tasks: 500 → 300/);

  const tinyTable = compareCounts({ workspaces: 4 }, { workspaces: 1 });
  assert.equal(tinyTable.ok, true, "fewer than 5 rows gone is not a warning");

  const exactlyTenPercent = compareCounts({ tasks: 100 }, { tasks: 90 });
  assert.equal(exactlyTenPercent.ok, true, "10% is allowed, more is not");
  assert.equal(compareCounts({ tasks: 100 }, { tasks: 89 }).ok, false);

  const newTable = compareCounts({ workspaces: 10 }, { workspaces: 10, sites: 3 });
  assert.equal(newTable.ok, true, "a table not counted last time isn't a drop");
});

test("restore test: never or over 92 days ago fails, recent passes", () => {
  assert.equal(restoreDrillState(null, NOW).ok, false);
  assert.match(restoreDrillState(null, NOW).detail, /never/i);
  assert.equal(restoreDrillState(hoursAgo(24 * 30), NOW).ok, true);
  assert.match(restoreDrillState(hoursAgo(24 * 30), NOW).detail, /30 days ago/);
  assert.equal(restoreDrillState(hoursAgo(24 * 92), NOW).ok, true);
  assert.equal(restoreDrillState(hoursAgo(24 * 93), NOW).ok, false);
});

test("ages read naturally", () => {
  assert.equal(ageText(10 * 60_000), "less than an hour ago");
  assert.equal(ageText(3_600_000), "1 hour ago");
  assert.equal(ageText(5 * 3_600_000), "5 hours ago");
  assert.equal(ageText(50 * 3_600_000), "2 days ago");
  assert.match(restoreDrillState(new Date(NOW.getTime() - 60_000).toISOString(), NOW).detail, /less than an hour ago/);
});
