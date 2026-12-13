import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanTarget, parseRunAt, scheduledUpdatesText, scheduleNotice, whenText, type ScheduledUpdate } from "../../src/lib/sites/schedule-update";

const NOW = new Date("2027-12-01T10:00:00Z");

test("parseRunAt reads a time with its time zone", () => {
  assert.deepEqual(parseRunAt("2027-12-20T09:00:00Z", NOW), { ok: true, at: new Date("2027-12-20T09:00:00Z") });
  assert.deepEqual(parseRunAt(" 2027-12-20T09:00+05:00 ", NOW), { ok: true, at: new Date("2027-12-20T04:00:00Z") });
  assert.deepEqual(parseRunAt("2027-12-20T09:00:00.000-0500", NOW), { ok: true, at: new Date("2027-12-20T14:00:00Z") });
});

test("parseRunAt refuses unclear, impossible, past and far-off times", () => {
  const zone = { ok: false, error: "Give the date and time with the time zone, e.g. 2027-12-20T09:00:00+00:00 (Z means UTC)." };
  assert.deepEqual(parseRunAt("2027-12-20T09:00:00", NOW), zone);
  assert.deepEqual(parseRunAt("20 Dec 2027 9am", NOW), zone);
  assert.deepEqual(parseRunAt(1797000000000, NOW), zone);
  assert.deepEqual(parseRunAt(undefined, NOW), zone);
  assert.deepEqual(parseRunAt("2027-02-30T09:00:00Z", NOW), { ok: false, error: "That date doesn't exist. Check the day and month." });
  assert.deepEqual(parseRunAt("2027-12-20T25:00:00Z", NOW), { ok: false, error: "That date doesn't exist. Check the day and month." });
  assert.deepEqual(parseRunAt("2027-12-20T24:00:00Z", NOW), { ok: false, error: "That date doesn't exist. Check the day and month." });
  const soon = { ok: false, error: "That time has passed or is less than 5 minutes away. Pick a later time." };
  assert.deepEqual(parseRunAt("2027-12-01T10:04:00Z", NOW), soon);
  assert.deepEqual(parseRunAt("2027-11-30T10:00:00Z", NOW), soon);
  assert.equal(parseRunAt("2027-12-01T10:05:00Z", NOW).ok, true);
  assert.deepEqual(parseRunAt("2029-01-01T10:00:00Z", NOW), { ok: false, error: "Pick a time within the next year." });
  assert.equal(parseRunAt("2028-11-30T10:00:00Z", NOW).ok, true);
});

test("cleanTarget and whenText", () => {
  assert.equal(cleanTarget("live"), "live");
  assert.equal(cleanTarget(" Preview "), "preview");
  assert.equal(cleanTarget(undefined), "preview");
  assert.equal(cleanTarget("production"), null);
  assert.equal(whenText(new Date("2027-12-20T09:05:00Z")), "Mon 20 Dec 2027, 09:05 UTC");
});

const row = (over: Partial<ScheduledUpdate>): ScheduledUpdate => ({
  id: "u1",
  siteId: "s1",
  siteName: "Ann's Bakery",
  version: 3,
  target: "live",
  runAt: "2027-12-20T09:00:00Z",
  status: "pending",
  error: null,
  doneAt: null,
  ...over,
});

test("scheduledUpdatesText lists waiting changes soonest first, then results latest first", () => {
  const text = scheduledUpdatesText([
    row({ id: "d1", status: "done", target: "preview", version: 2, runAt: "2027-11-20T09:00:00Z", doneAt: "2027-11-20T09:01:00Z" }),
    row({ id: "f1", status: "failed", runAt: "2027-11-21T09:00:00Z", error: "Version 3 wasn't found." }),
    row({ id: "p2", runAt: "2027-12-27T09:00:00Z", version: 1 }),
    row({ id: "p1" }),
    row({ id: "c1", status: "cancelled" }),
  ]);
  assert.equal(
    text,
    [
      "Scheduled website changes (times in UTC):",
      `- [p1] "Ann's Bakery": version 3 on the live website, Mon 20 Dec 2027, 09:00 UTC (waiting)`,
      `- [p2] "Ann's Bakery": version 1 on the live website, Mon 27 Dec 2027, 09:00 UTC (waiting)`,
      "Recent results:",
      `- [c1] "Ann's Bakery": version 3 on the live website, Mon 20 Dec 2027, 09:00 UTC (cancelled)`,
      `- [f1] "Ann's Bakery": version 3 on the live website, Sun 21 Nov 2027, 09:00 UTC (didn't work: Version 3 wasn't found.)`,
      `- [d1] "Ann's Bakery": version 2 on the preview link, Sat 20 Nov 2027, 09:00 UTC (done)`,
    ].join("\n"),
  );
  assert.equal(scheduledUpdatesText([]), "No scheduled website changes.");
  assert.equal(scheduledUpdatesText([row({ status: "running" })]), [
    "Scheduled website changes (times in UTC):",
    `- [u1] "Ann's Bakery": version 3 on the live website, Mon 20 Dec 2027, 09:00 UTC (happening now)`,
  ].join("\n"));
});

test("scheduleNotice says what happened in plain words", () => {
  assert.deepEqual(scheduleNotice(row({}), null), { title: `Scheduled change done: "Ann's Bakery"`, body: "Version 3 is now on the live website." });
  assert.deepEqual(scheduleNotice(row({ target: "preview" }), "Version 3 wasn't found."), {
    title: `Scheduled change didn't work: "Ann's Bakery"`,
    body: "Version 3 wasn't put on the preview link: Version 3 wasn't found.",
  });
  assert.ok(scheduleNotice(row({}), "x".repeat(900)).body.length <= 400);
});
