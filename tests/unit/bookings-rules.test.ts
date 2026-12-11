import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBookingSetup, describeBookingSettings, parseHours, type BookingSettings } from "../../src/lib/bookings/rules";

const ok = (input: Record<string, unknown>, current?: BookingSettings | null) => {
  const r = parseBookingSetup(input, current ?? null);
  if ("error" in r) assert.fail(r.error);
  return r.settings;
};
const err = (input: Record<string, unknown>, current?: BookingSettings | null) => {
  const r = parseBookingSetup(input, current ?? null);
  assert.ok("error" in r, "expected an error");
  return r.error;
};

const first = {
  time_zone: "Europe/London",
  services: [{ name: "Check-up", minutes: 30, price: "£45" }, { name: "Hygienist visit", minutes: 45 }],
  hours: { mon: "09:00-17:00", tue: "9:00-12:00, 13:00 - 17:30", sat: "closed" },
};

test("opening hours in plain words", () => {
  assert.deepEqual(parseHours("09:00-17:00"), [["09:00", "17:00"]]);
  assert.deepEqual(parseHours("9am-5pm"), [["09:00", "17:00"]]);
  assert.deepEqual(parseHours("12pm-12:30pm"), [["12:00", "12:30"]]);
  assert.deepEqual(parseHours(" 13:00 - 17:30 , 9:00-12:00 "), [["09:00", "12:00"], ["13:00", "17:30"]]);
  assert.deepEqual(parseHours("closed"), []);
  assert.deepEqual(parseHours(""), []);
  assert.deepEqual(parseHours("18:00-24:00"), [["18:00", "24:00"]]);
  for (const bad of ["17:00-09:00", "9-5", "9-17", "25:00-26:00", "09:00-12:00, 11:00-13:00", "1:00-2:00,3:00-4:00,5:00-6:00,7:00-8:00", "09:60-10:00"]) {
    assert.ok(typeof parseHours(bad) === "string", `${bad} should be refused`);
  }
});

test("a new booking page: defaults filled in, service ids from names", () => {
  const s = ok(first);
  assert.equal(s.enabled, true);
  assert.equal(s.timeZone, "Europe/London");
  assert.deepEqual(s.services.map((x) => [x.id, x.name, x.minutes, x.price]), [["check-up", "Check-up", 30, "£45"], ["hygienist-visit", "Hygienist visit", 45, null]]);
  assert.deepEqual(s.hours, { mon: [["09:00", "17:00"]], tue: [["09:00", "12:00"], ["13:00", "17:30"]] });
  assert.equal(s.minNoticeMinutes, 120);
  assert.equal(s.maxDaysAhead, 60);
  assert.equal(s.stepMinutes, 30);
  assert.equal(s.bufferMinutes, 0);
  assert.equal(s.capacity, 1);
  assert.equal(s.clock, "24h");
  assert.equal(s.calendarProvider, null);
  assert.equal(ok({ ...first, time_zone: "America/Chicago" }).clock, "12h");
});

test("a new page needs a time zone, services and some opening hours", () => {
  assert.match(err({ ...first, time_zone: undefined }), /time zone/i);
  assert.match(err({ ...first, time_zone: "Mars/Olympus" }), /time zone/i);
  assert.match(err({ ...first, services: [] }), /service/i);
  assert.match(err({ ...first, hours: { sat: "closed" } }), /opening hours/i);
  assert.match(err({ ...first, hours: { mon: "17:00-09:00" } }), /Mon/);
  assert.match(err({ ...first, hours: { funday: "09:00-17:00" } }), /funday/);
});

test("services are checked", () => {
  assert.match(err({ ...first, services: [{ name: "Long", minutes: 600 }] }), /minutes/);
  assert.match(err({ ...first, services: [{ name: "", minutes: 30 }] }), /name/);
  assert.match(err({ ...first, services: [{ name: "Cut", minutes: 30 }, { name: "cut", minutes: 45 }] }), /twice/);
  assert.match(err({ ...first, services: Array.from({ length: 21 }, (_, i) => ({ name: `S${i}`, minutes: 30 })) }), /20/);
});

test("limits and contact details are checked", () => {
  assert.match(err({ ...first, capacity: 0 }), /customers at the same time/);
  assert.match(err({ ...first, step_minutes: 7 }), /every/);
  assert.match(err({ ...first, max_days_ahead: 400 }), /365/);
  assert.match(err({ ...first, closed_dates: ["25/12/2027"] }), /YYYY-MM-DD/);
  assert.match(err({ ...first, contact_email: "not an email" }), /email/);
  assert.match(err({ ...first, calendar: "yahoo" }), /calendar/i);
  const s = ok({ ...first, min_notice_hours: 24, max_days_ahead: 90, buffer_minutes: 10, capacity: 3, step_minutes: 15, closed_dates: ["2027-12-26", "2027-12-25", "2027-12-25"], contact_email: "Hello@Smile.example", contact_phone: "020 7946 0000", confirmation_note: "Please arrive 5 minutes early.", calendar: "google", calendar_account: "owner@smile.example" });
  assert.deepEqual([s.minNoticeMinutes, s.maxDaysAhead, s.bufferMinutes, s.capacity, s.stepMinutes], [1440, 90, 10, 3, 15]);
  assert.deepEqual(s.closedDates, ["2027-12-25", "2027-12-26"]);
  assert.equal(s.contactEmail, "hello@smile.example");
  assert.equal(s.calendarProvider, "google");
  assert.equal(s.calendarAccount, "owner@smile.example");
});

test("changing a page keeps what wasn't mentioned", () => {
  const current = ok({ ...first, capacity: 2, contact_phone: "020 7946 0000", calendar: "microsoft" });
  const s = ok({ hours: { sun: "10:00-14:00" } }, current);
  assert.deepEqual(s.services, current.services);
  assert.equal(s.capacity, 2);
  assert.equal(s.contactPhone, "020 7946 0000");
  assert.equal(s.calendarProvider, "microsoft");
  // Hours given replace the whole week (a day left out is closed)
  assert.deepEqual(s.hours, { sun: [["10:00", "14:00"]] });
  assert.equal(ok({ enabled: false }, current).enabled, false);
  assert.equal(ok({ calendar: "none" }, current).calendarProvider, null);
  assert.equal(ok({ contact_phone: "" }, current).contactPhone, null);
});

test("the summary says exactly what customers will be offered", () => {
  const s = ok({ ...first, closed_dates: ["2027-12-25"], buffer_minutes: 10, contact_email: "hello@smile.example", calendar: "google", calendar_account: "owner@smile.example", confirmation_note: "Please arrive 5 minutes early." });
  const text = describeBookingSettings(s, { siteName: "Smile Dental", url: "https://baba.example/book/abc" });
  assert.match(text, /Online booking for Smile Dental: on/);
  assert.match(text, /https:\/\/baba\.example\/book\/abc/);
  assert.match(text, /- Check-up: 30 min, £45/);
  assert.match(text, /- Hygienist visit: 45 min/);
  assert.match(text, /Mon: 09:00–17:00/);
  assert.match(text, /Tue: 09:00–12:00, 13:00–17:30/);
  assert.match(text, /Closed: Wed, Thu, Fri, Sat, Sun/);
  assert.match(text, /Closed dates: Sat 25 Dec 2027/);
  assert.match(text, /at least 2 hours ahead/);
  assert.match(text, /10 minutes between bookings/);
  assert.match(text, /1 customer at a time/);
  assert.match(text, /Google calendar \(owner@smile\.example\)/);
  assert.match(text, /hello@smile\.example/);
  assert.match(text, /Please arrive 5 minutes early\./);
  assert.match(describeBookingSettings({ ...s, enabled: false }, { siteName: "Smile Dental", url: "u" }), /: off/);
});

test("service ids in website links stay put: names without Latin letters, reordering and renaming", () => {
  const a = { name: "مشاورت", minutes: 30 };
  const b = { name: "معائنہ", minutes: 45 };
  const one = ok({ ...first, services: [a, b] }).services;
  const two = ok({ ...first, services: [b, a] }).services;
  assert.notEqual(one[0].id, one[1].id);
  assert.match(one[0].id, /^[a-z0-9-]+$/, "safe in a link");
  assert.equal(two.find((x) => x.name === a.name)!.id, one[0].id, "reordering doesn't move a link to another service");

  // Renaming with the existing id keeps the website's links working
  const current = ok(first);
  const renamed = ok({ services: [{ id: "check-up", name: "Dental check", minutes: 30 }, { name: "Hygienist visit", minutes: 45 }] }, current).services;
  assert.equal(renamed[0].id, "check-up");
  assert.equal(renamed[0].name, "Dental check");
  // An id that isn't one of this page's services is ignored
  assert.equal(ok({ services: [{ id: "made-up", name: "Whitening", minutes: 60 }] }, current).services[0].id, "whitening");
  assert.match(err({ services: [{ id: "check-up", name: "A", minutes: 30 }, { id: "check-up", name: "B", minutes: 30 }] }, current), /twice/);
});
