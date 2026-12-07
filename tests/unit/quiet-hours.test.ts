import assert from "node:assert/strict";
import { test } from "node:test";
import { holdForQuietHours, inQuietHours, localMinutes, parseQuietHours, type QuietHours } from "../../src/lib/push/quiet-hours";

const night: QuietHours = { enabled: true, from: "22:00", to: "07:00", allowUrgent: true };
const day: QuietHours = { enabled: true, from: "09:00", to: "17:30", allowUrgent: false };

test("reads the local time in the person's time zone", () => {
  const at = new Date("2026-12-07T12:00:00Z");
  assert.equal(localMinutes("UTC", at), 12 * 60);
  assert.equal(localMinutes("Asia/Karachi", at), 17 * 60); // UTC+5
  assert.equal(localMinutes("America/New_York", at), 7 * 60); // UTC-5 in December
  assert.equal(localMinutes("Asia/Kolkata", at), 17 * 60 + 30); // UTC+5:30
  assert.equal(localMinutes("Not/AZone", at), 12 * 60); // unknown zone: UTC
});

test("a window past midnight covers late evening and early morning", () => {
  const tz = "Asia/Karachi"; // UTC+5
  assert.equal(inQuietHours(night, tz, new Date("2026-12-07T17:00:00Z")), true); // 22:00 local (start is included)
  assert.equal(inQuietHours(night, tz, new Date("2026-12-07T20:30:00Z")), true); // 01:30 local
  assert.equal(inQuietHours(night, tz, new Date("2026-12-07T01:59:00Z")), true); // 06:59 local
  assert.equal(inQuietHours(night, tz, new Date("2026-12-07T02:00:00Z")), false); // 07:00 local (end is not)
  assert.equal(inQuietHours(night, tz, new Date("2026-12-07T09:00:00Z")), false); // 14:00 local
});

test("a daytime window is a plain range", () => {
  assert.equal(inQuietHours(day, "UTC", new Date("2026-12-07T08:59:00Z")), false);
  assert.equal(inQuietHours(day, "UTC", new Date("2026-12-07T09:00:00Z")), true);
  assert.equal(inQuietHours(day, "UTC", new Date("2026-12-07T17:29:00Z")), true);
  assert.equal(inQuietHours(day, "UTC", new Date("2026-12-07T17:30:00Z")), false);
});

test("the same moment is quiet in one time zone and not another", () => {
  const at = new Date("2026-12-07T04:00:00Z");
  assert.equal(inQuietHours(night, "UTC", at), true); // 04:00
  assert.equal(inQuietHours(night, "Asia/Karachi", at), false); // 09:00
  assert.equal(inQuietHours(night, "America/Los_Angeles", at), false); // 20:00 the evening before
  assert.equal(inQuietHours(night, "America/Los_Angeles", new Date("2026-12-07T07:00:00Z")), true); // 23:00 the evening before
});

test("off, equal times or broken values never hold anything", () => {
  const at = new Date("2026-12-07T23:00:00Z");
  assert.equal(inQuietHours({ ...night, enabled: false }, "UTC", at), false);
  assert.equal(inQuietHours({ ...night, from: "08:00", to: "08:00" }, "UTC", at), false);
  assert.equal(inQuietHours(null, "UTC", at), false);
  assert.equal(parseQuietHours({ enabled: true, from: "25:00", to: "07:00" }), null);
  assert.equal(parseQuietHours("nope"), null);
  assert.deepEqual(parseQuietHours({ enabled: true, from: "22:00", to: "07:00" }), { enabled: true, from: "22:00", to: "07:00", allowUrgent: true });
});

test("approvals come through only when the person allows it", () => {
  const at = new Date("2026-12-07T23:00:00Z"); // 23:00 UTC
  assert.equal(holdForQuietHours(night, "UTC", false, at), true);
  assert.equal(holdForQuietHours(night, "UTC", true, at), false);
  assert.equal(holdForQuietHours({ ...night, allowUrgent: false }, "UTC", true, at), true);
  assert.equal(holdForQuietHours(night, "UTC", false, new Date("2026-12-07T12:00:00Z")), false);
});

test("the weekly digest is due Monday from 08:00 local, once", async () => {
  const { digestDueWeek } = await import("../../src/lib/briefing/time");
  // Monday 7 December 2026
  assert.equal(digestDueWeek("UTC", null, new Date("2026-12-07T07:59:00Z")), null); // 07:59
  assert.equal(digestDueWeek("UTC", null, new Date("2026-12-07T08:00:00Z")), "2026-12-07");
  assert.equal(digestDueWeek("UTC", "2026-12-07", new Date("2026-12-07T15:00:00Z")), null); // already sent
  assert.equal(digestDueWeek("UTC", "2026-11-30", new Date("2026-12-07T15:00:00Z")), "2026-12-07");
  assert.equal(digestDueWeek("UTC", null, new Date("2026-12-08T09:00:00Z")), null); // Tuesday
  // Monday 08:30 in Karachi is Monday 03:30 UTC
  assert.equal(digestDueWeek("Asia/Karachi", null, new Date("2026-12-07T03:30:00Z")), "2026-12-07");
  // Sunday evening in Los Angeles is already Monday in UTC: not due there yet
  assert.equal(digestDueWeek("America/Los_Angeles", null, new Date("2026-12-07T09:00:00Z")), null);
});
