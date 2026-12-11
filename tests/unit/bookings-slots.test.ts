import { test } from "node:test";
import assert from "node:assert/strict";
import { daySlots, findSlot, localDate, timeLabel, dayLabel, addDays, type SlotRules } from "../../src/lib/bookings/slots";

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString().replace(".000", "");

const base: SlotRules = {
  timeZone: "Europe/London",
  hours: { mon: [["09:00", "12:00"]] },
  closedDates: [],
  minNoticeMinutes: 0,
  maxDaysAhead: 60,
  bufferMinutes: 0,
  stepMinutes: 30,
  capacity: 1,
};
const empty = { now: at("2027-01-10T00:00:00Z"), busy: [], booked: [] };

test("a day's start times fit inside the opening hours", () => {
  const slots = daySlots(base, 60, "2027-01-11", empty);
  assert.deepEqual(slots.map((s) => iso(s.start)), ["2027-01-11T09:00:00Z", "2027-01-11T09:30:00Z", "2027-01-11T10:00:00Z", "2027-01-11T10:30:00Z", "2027-01-11T11:00:00Z"]);
  assert.equal(slots[4].end, at("2027-01-11T12:00:00Z"));
});

test("hours are the business's local time", () => {
  const slots = daySlots({ ...base, timeZone: "Asia/Karachi" }, 60, "2027-01-11", empty);
  assert.equal(iso(slots[0].start), "2027-01-11T04:00:00Z");
  assert.equal(timeLabel(slots[0].start, "Asia/Karachi"), "09:00");
  // Summer in London is an hour ahead of UTC
  const summer = daySlots(base, 60, "2027-07-12", { ...empty, now: at("2027-07-01T00:00:00Z") });
  assert.equal(iso(summer[0].start), "2027-07-12T08:00:00Z");
});

test("clock changes: times that don't exist are skipped, none repeated", () => {
  // 28 March 2027: London clocks go from 01:00 to 02:00
  const rules = { ...base, hours: { sun: [["00:00", "04:00"]] as [string, string][] } };
  const spring = daySlots(rules, 30, "2027-03-28", { ...empty, now: at("2027-03-01T00:00:00Z") });
  assert.deepEqual(
    spring.map((s) => timeLabel(s.start, "Europe/London")),
    ["00:00", "00:30", "02:00", "02:30", "03:00", "03:30"],
  );
  // Open only during the skipped hour: nothing to offer (not 02:00, which is outside the hours)
  assert.deepEqual(daySlots({ ...base, hours: { sun: [["01:00", "02:00"]] } }, 30, "2027-03-28", { ...empty, now: at("2027-03-01T00:00:00Z") }), []);
  // 31 October 2027: 01:00-02:00 happens twice; each start time is offered once
  const autumn = daySlots(rules, 30, "2027-10-31", { ...empty, now: at("2027-10-01T00:00:00Z") });
  const starts = autumn.map((s) => s.start);
  assert.equal(new Set(starts).size, starts.length);
  assert.deepEqual([...starts].sort((a, b) => a - b), starts);
});

test("closed days, days without hours and days too far ahead have no times", () => {
  assert.deepEqual(daySlots({ ...base, closedDates: ["2027-01-11"] }, 60, "2027-01-11", empty), []);
  assert.deepEqual(daySlots(base, 60, "2027-01-12", empty), []);
  assert.deepEqual(daySlots({ ...base, maxDaysAhead: 30 }, 60, "2027-02-15", empty), []);
  // A service longer than the opening hours never fits
  assert.deepEqual(daySlots(base, 240, "2027-01-11", empty), []);
});

test("minimum notice hides times that are too soon, and past times", () => {
  const now = at("2027-01-11T09:10:00Z");
  assert.deepEqual(daySlots({ ...base, minNoticeMinutes: 60 }, 60, "2027-01-11", { ...empty, now }).map((s) => iso(s.start)), ["2027-01-11T10:30:00Z", "2027-01-11T11:00:00Z"]);
  assert.equal(daySlots(base, 60, "2027-01-11", { ...empty, now })[0].start, at("2027-01-11T09:30:00Z"));
});

test("calendar busy times block overlapping slots, with the gap between bookings", () => {
  const busy = [{ start: at("2027-01-11T10:00:00Z"), end: at("2027-01-11T10:45:00Z") }];
  assert.deepEqual(daySlots(base, 60, "2027-01-11", { ...empty, busy }).map((s) => iso(s.start)), ["2027-01-11T09:00:00Z", "2027-01-11T11:00:00Z"]);
  assert.deepEqual(daySlots({ ...base, bufferMinutes: 15 }, 60, "2027-01-11", { ...empty, busy }).map((s) => iso(s.start)), ["2027-01-11T11:00:00Z"]);
});

test("Baba's own calendar events for bookings don't block twice", () => {
  const busy = [{ start: at("2027-01-11T09:00:00Z"), end: at("2027-01-11T10:00:00Z"), id: "evt1" }];
  const booked = [{ start: at("2027-01-11T09:00:00Z"), end: at("2027-01-11T10:00:00Z") }];
  const rules = { ...base, capacity: 2 };
  // With room for two at once, the first booking's own calendar event mustn't fill the slot
  assert.equal(daySlots(rules, 60, "2027-01-11", { ...empty, busy, booked, ownEventIds: ["evt1"] })[0].start, at("2027-01-11T09:00:00Z"));
  assert.notEqual(daySlots(rules, 60, "2027-01-11", { ...empty, busy, booked })[0].start, at("2027-01-11T09:00:00Z"));
});

test("capacity: a slot is full once that many bookings overlap it", () => {
  const one = [{ start: at("2027-01-11T09:00:00Z"), end: at("2027-01-11T10:00:00Z") }];
  const starts = (capacity: number, booked: typeof one) => daySlots({ ...base, capacity }, 60, "2027-01-11", { ...empty, booked }).map((s) => iso(s.start));
  assert.deepEqual(starts(1, one), ["2027-01-11T10:00:00Z", "2027-01-11T10:30:00Z", "2027-01-11T11:00:00Z"]);
  assert.equal(starts(2, one).length, 5);
  assert.deepEqual(starts(2, [...one, ...one]), starts(1, one));
});

test("capacity counts the busiest moment, not every booking the time touches", () => {
  // Room for two: 09:00-10:00 and 10:00-11:00 never overlap, so 09:30-10:30 has only one other person at any moment
  const backToBack = [
    { start: at("2027-01-11T09:00:00Z"), end: at("2027-01-11T10:00:00Z") },
    { start: at("2027-01-11T10:00:00Z"), end: at("2027-01-11T11:00:00Z") },
  ];
  const starts = (rules: SlotRules, booked: typeof backToBack) => daySlots(rules, 60, "2027-01-11", { ...empty, booked }).map((s) => iso(s.start));
  assert.ok(starts({ ...base, capacity: 2 }, backToBack).includes("2027-01-11T09:30:00Z"));
  assert.ok(starts({ ...base, capacity: 2 }, [backToBack[1], backToBack[0]]).includes("2027-01-11T09:30:00Z"), "in any order");
  // With a 15-minute gap after each booking, both are "busy" from 10:00 to 10:15: full then
  assert.ok(!starts({ ...base, capacity: 2, bufferMinutes: 15 }, backToBack).includes("2027-01-11T09:30:00Z"));
  // Two bookings that really overlap fill the moment they share
  const overlapping = [backToBack[0], { start: at("2027-01-11T09:30:00Z"), end: at("2027-01-11T10:30:00Z") }];
  assert.ok(!starts({ ...base, capacity: 2 }, overlapping).includes("2027-01-11T09:00:00Z"));
  assert.ok(starts({ ...base, capacity: 3 }, overlapping).includes("2027-01-11T09:00:00Z"));
  assert.ok(starts({ ...base, capacity: 2 }, overlapping).includes("2027-01-11T10:30:00Z"), "after both have ended");
});

test("findSlot accepts only a start time the page would offer", () => {
  assert.equal(findSlot(base, 60, at("2027-01-11T09:30:00Z"), empty)?.end, at("2027-01-11T10:30:00Z"));
  assert.equal(findSlot(base, 60, at("2027-01-11T09:40:00Z"), empty), null, "not on the 30-minute steps");
  assert.equal(findSlot(base, 60, at("2027-01-11T11:30:00Z"), empty), null, "would end after closing");
  assert.equal(findSlot(base, 60, at("2027-01-12T09:00:00Z"), empty), null, "closed that day");
  const booked = [{ start: at("2027-01-11T09:00:00Z"), end: at("2027-01-11T10:00:00Z") }];
  assert.equal(findSlot(base, 60, at("2027-01-11T09:30:00Z"), { ...empty, booked }), null, "taken");
  assert.equal(findSlot(base, 60, Number.NaN, empty), null);
});

test("a day can close at midnight", () => {
  const rules = { ...base, hours: { mon: [["22:00", "24:00"]] as [string, string][] } };
  assert.deepEqual(daySlots(rules, 60, "2027-01-11", empty).map((s) => iso(s.start)), ["2027-01-11T22:00:00Z", "2027-01-11T22:30:00Z", "2027-01-11T23:00:00Z"]);
});

test("dates and labels", () => {
  assert.equal(localDate(at("2027-01-10T23:30:00Z"), "Asia/Karachi"), "2027-01-11");
  assert.equal(addDays("2027-01-31", 1), "2027-02-01");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
  assert.equal(dayLabel("2027-01-11"), "Mon 11 Jan");
  assert.equal(timeLabel(at("2027-01-11T13:30:00Z"), "Europe/London"), "13:30");
  assert.equal(timeLabel(at("2027-01-11T18:30:00Z"), "America/New_York", "12h"), "1:30 pm");
});
