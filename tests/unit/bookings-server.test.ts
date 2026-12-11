import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { CalendarApi, CalendarEvent } from "../../src/lib/bookings/calendar-api";
import type { Span } from "../../src/lib/bookings/slots";

// Online booking on the server (src/lib/bookings/bookings.ts) against the stand-in database: setting up a
// website's booking page, the free times customers see, booking (checked again at the last moment, with the
// calendar), confirmation emails and cancel links, owners and admins told, the business cancelling, Baba's
// tools, and one workspace never seeing another's bookings. The calendar and email are fakes.
// The double-booking lock itself is tested on real PostgreSQL in bookings-sql.test.ts.

const SERVER = fileURLToPath(new URL("../fixtures/mock-supabase/server.cjs", import.meta.url));
const port = 59900 + Math.floor(Math.random() * 90);
const rest = `http://127.0.0.1:${port}/rest/v1`;
let mock: ChildProcess;

type Bookings = typeof import("../../src/lib/bookings/bookings");
let bk: Bookings;

const WS = randomUUID();
const OTHER_WS = randomUUID();
const OWNER = randomUUID();
const ADMIN = randomUUID();
const MEMBER = randomUUID();
const VIEWER = randomUUID();
const STRANGER = randomUUID();
const SITE = randomUUID();
const OTHER_SITE = randomUUID();
const SLUG = "smiledentalabcdefgh";
const OTHER_SLUG = "othersiteabcdefghij";
// Sunday 10 January 2027, midday in London
let now = Date.parse("2027-01-10T12:00:00Z");
const MON_9 = Date.parse("2027-01-11T09:00:00Z");

type Mail = { to: string; subject: string; text: string; html: string; replyTo?: string; fromName?: string };
let mails: Mail[] = [];
let busy: Span[] = [];
let calendarDown = false;
let createDown = false;
let created: CalendarEvent[] = [];
let removed: string[] = [];
let removeDown = false;
let calendarAccounts: (string | null)[] = [];
const calendar: CalendarApi = {
  async busy() {
    if (calendarDown) throw new Error("The Google sign-in has expired. Reconnect Google on Baba's Integrations page.");
    return busy;
  },
  async create(event) {
    if (createDown) throw new Error("Google Calendar said: Boom");
    created.push(event);
    return `evt${created.length}`;
  },
  async remove(id) {
    if (removeDown) throw new Error("Google Calendar said: Boom");
    removed.push(id);
  },
};
const deps = {
  now: () => now,
  sendEmail: async (m: Mail) => {
    mails.push(m);
    return true;
  },
  calendar: async (_provider: string, account: string | null) => {
    calendarAccounts.push(account);
    return calendar;
  },
};
const scope = (role = "owner", user = OWNER, workspaceId = WS) => ({ workspaceId, userId: user, role, deps });

async function insert(table: string, row: Record<string, unknown>) {
  const response = await fetch(`${rest}/${table}`, { method: "POST", headers: { "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify([row]) });
  assert.ok(response.ok, `saving to ${table} answered ${response.status}`);
  return ((await response.json()) as { id: string }[])[0];
}
async function rows<T = Record<string, unknown>>(table: string, query: string) {
  return (await (await fetch(`${rest}/${table}?${query}`)).json()) as T[];
}
async function patch(table: string, query: string, values: Record<string, unknown>) {
  await fetch(`${rest}/${table}?${query}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values) });
}
type BookingRow = { id: string; workspace_id: string; site_id: string; reference: string; status: string; cancelled_by: string | null; starts_at: string; customer_name: string; customer_email: string; calendar_event_id: string | null; calendar_error: string | null; cancel_token_hash: string };
const bookingRows = (workspaceId = WS) => rows<BookingRow>("bookings", `workspace_id=eq.${workspaceId}&order=created_at.asc`);
type NoteRow = { user_id: string; title: string; body: string; link: string | null };
const notes = (userId: string) => rows<NoteRow>("notifications", `user_id=eq.${userId}`);

const setup = {
  site: "Smile Dental",
  time_zone: "Europe/London",
  services: [{ name: "Check-up", minutes: 30, price: "£45" }, { name: "Hygienist visit", minutes: 60 }],
  hours: { mon: "09:00-12:00", tue: "09:00-12:00" },
  calendar: "google",
  contact_email: "hello@smile.example",
  confirmation_note: "Please arrive 5 minutes early.",
};
const form = (overrides: Record<string, string> = {}) => ({ service: "check-up", start: new Date(MON_9).toISOString(), name: "Ann Lee", email: "ann@example.com", phone: "07700 900123", note: "First visit", ...overrides });
const cancelLink = (mail: Mail) => {
  const m = /\/book\/[a-z0-9]+\/cancel\?token=([A-Za-z0-9_-]+)/.exec(mail.text);
  assert.ok(m, "the email has a cancel link");
  return m[1];
};

before(async () => {
  mock = spawn(process.execPath, [SERVER], {
    env: { NODE_ENV: "test", PATH: process.env.PATH, MOCK_PORT: String(port), STORE: "1", MOCK_EXACT_FILTERS: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the stand-in didn't start")), 10_000);
    mock.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes(`on ${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    mock.on("exit", (code) => reject(new Error(`the stand-in stopped (${code})`)));
  });
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${port}`;
  process.env.SUPABASE_SECRET_KEY = "bookings-test-key-0123456789";
  process.env.NEXT_PUBLIC_SITE_URL = "https://baba.example.test";
  bk = await import("../../src/lib/bookings/bookings");
  for (const [user, role] of [
    [OWNER, "owner"],
    [ADMIN, "admin"],
    [MEMBER, "member"],
    [VIEWER, "viewer"],
  ]) {
    await insert("workspace_members", { workspace_id: WS, user_id: user, role });
    await insert("profiles", { id: user, email: `e2e-${role}@baba.test` });
  }
  await insert("workspace_members", { workspace_id: OTHER_WS, user_id: STRANGER, role: "owner" });
  await insert("sites", { id: SITE, workspace_id: WS, name: "Smile Dental", slug: SLUG, status: "preview" });
  await insert("sites", { id: OTHER_SITE, workspace_id: OTHER_WS, name: "Other Clinic", slug: OTHER_SLUG, status: "preview" });
});
after(() => {
  mock?.kill();
});

test("setting up a booking page: checked, saved, described; viewers and other workspaces can't", async () => {
  const viewer = await bk.runBookingTool("bookings_setup", setup, scope("viewer", VIEWER));
  assert.equal(viewer.isError, true);
  assert.match(viewer.text, /Viewers/);
  const wrong = await bk.runBookingTool("bookings_setup", { ...setup, site: "Nope" }, scope());
  assert.equal(wrong.isError, true);
  assert.match(wrong.text, /Smile Dental/, "lists the websites there are");
  const other = await bk.runBookingTool("bookings_setup", { ...setup, site: OTHER_SITE }, scope());
  assert.equal(other.isError, true, "another workspace's website");
  const bad = await bk.runBookingTool("bookings_setup", { ...setup, hours: { mon: "17:00-09:00" } }, scope());
  assert.equal(bad.isError, true);
  assert.equal((await rows("booking_pages", `site_id=eq.${SITE}`)).length, 0, "nothing saved yet");

  const done = await bk.runBookingTool("bookings_setup", setup, scope("member", MEMBER));
  assert.equal(done.isError, false, done.text);
  assert.match(done.text, /Online booking for Smile Dental: on/);
  assert.match(done.text, new RegExp(`https://baba\\.example\\.test/book/${SLUG}`));
  assert.match(done.text, /__BABA_BOOKING_URL__/, "tells Baba what the website should link to");
  assert.match(done.text, /Check-up: __BABA_BOOKING_URL__\?service=check-up/, "and the link for one service");
  assert.match(done.text, /Hygienist visit: __BABA_BOOKING_URL__\?service=hygienist-visit/);
  const [page] = await rows<{ workspace_id: string; time_zone: string; services: { id: string }[]; calendar_provider: string; min_notice_minutes: number }>("booking_pages", `site_id=eq.${SITE}`);
  assert.equal(page.workspace_id, WS);
  assert.equal(page.time_zone, "Europe/London");
  assert.deepEqual(page.services.map((s) => s.id), ["check-up", "hygienist-visit"]);
  assert.equal(page.calendar_provider, "google");
  assert.equal(page.min_notice_minutes, 120);
  // A change keeps the rest
  const changed = await bk.runBookingTool("bookings_setup", { site: "Smile Dental", buffer_minutes: 0, capacity: 1 }, scope());
  assert.equal(changed.isError, false, changed.text);
  assert.equal((await rows("booking_pages", `site_id=eq.${SITE}`)).length, 1, "still one page");
  assert.match(changed.text, /Check-up: 30 min, £45/);
});

test("free times: opening hours less calendar busy times and bookings; an unreadable calendar shows none and tells managers once", async () => {
  const loaded = await bk.loadBookingPage(SLUG);
  assert.ok(loaded);
  assert.equal((await bk.loadBookingPage("nosuchsiteabcdefgh")), null);
  busy = [{ start: Date.parse("2027-01-11T10:00:00Z"), end: Date.parse("2027-01-11T10:30:00Z"), id: "dentist" }];
  const free = await bk.availability(loaded!, "check-up", "2027-01-11", 2, deps);
  assert.ok(free.ok);
  const monday = free.days.find((d) => d.date === "2027-01-11")!;
  assert.deepEqual(monday.slots.map((s) => s.label), ["09:00", "09:30", "10:30", "11:00", "11:30"]);
  assert.equal(monday.label, "Mon 11 Jan");

  calendarDown = true;
  try {
    const down = await bk.availability(loaded!, "check-up", "2027-01-11", 2, deps);
    assert.equal(down.ok, false);
    assert.match((down as { message: string }).message, /can't take bookings online right now/i);
    await bk.availability(loaded!, "check-up", "2027-01-11", 2, deps);
    const ownerNotes = (await notes(OWNER)).filter((n) => /calendar/i.test(n.title));
    assert.equal(ownerNotes.length, 1, "told once, not on every visit");
    assert.match(ownerNotes[0].body, /Reconnect Google/);
    assert.equal((await notes(MEMBER)).filter((n) => /calendar/i.test(n.title)).length, 0);
  } finally {
    // So a failure here doesn't spill into the later tests
    calendarDown = false;
    busy = [];
  }
});

test("booking: confirmed, added to the calendar, the customer emailed with a cancel link, owners and admins told", async () => {
  mails = [];
  created = [];
  const result = await bk.createBooking(SLUG, form(), deps);
  assert.ok(result.ok, JSON.stringify(result));
  assert.match(result.reference, /^[A-Z0-9]{6}$/);
  const [row] = await bookingRows();
  assert.equal(row.status, "confirmed");
  assert.equal(row.customer_name, "Ann Lee");
  assert.equal(row.starts_at.slice(0, 16), "2027-01-11T09:00");
  assert.equal(row.calendar_event_id, "evt1");
  assert.equal(created[0].title, "Check-up: Ann Lee");
  assert.match(created[0].details, /ann@example\.com/);
  assert.match(created[0].details, /07700 900123/);
  assert.match(created[0].details, new RegExp(result.reference));

  const customer = mails.find((m) => m.to === "ann@example.com")!;
  assert.ok(customer, "the customer got an email");
  assert.match(customer.subject, /Smile Dental/);
  assert.match(customer.text, /Check-up/);
  assert.match(customer.text, /Mon 11 Jan.*09:00/);
  assert.match(customer.text, /09:00 \(Europe\/London time\)/, "the customer's email says which time zone");
  assert.match(result.when, /\(Europe\/London time\)$/, "and so does the 'You're booked' page");
  assert.equal(created[0].title, "Check-up: Ann Lee", "the business's own calendar needs no zone");
  assert.match(customer.text, new RegExp(result.reference));
  assert.match(customer.text, /Please arrive 5 minutes early\./);
  assert.equal(customer.replyTo, "hello@smile.example");
  assert.equal(customer.fromName, "Smile Dental");
  const token = cancelLink(customer);
  assert.notEqual(row.cancel_token_hash, token, "only a fingerprint of the link is stored");

  const ownerNote = (await notes(OWNER)).find((n) => /New booking/.test(n.title))!;
  assert.ok(ownerNote);
  assert.match(ownerNote.title, /Check-up/);
  assert.match(ownerNote.body, /Ann Lee/);
  assert.equal(ownerNote.link, `/sites/${SITE}`);
  assert.ok((await notes(ADMIN)).some((n) => /New booking/.test(n.title)));
  assert.equal((await notes(MEMBER)).filter((n) => /New booking/.test(n.title)).length, 0);
  assert.ok(mails.some((m) => m.to === "e2e-owner@baba.test" && /New booking/.test(m.subject)));
});

test("pressing Confirm twice (or refreshing the page) gives back the same booking: no second booking, email or error", async () => {
  mails = [];
  created = [];
  const before = await bookingRows();
  const again = await bk.createBooking(SLUG, form({ email: "Ann@Example.com" }), deps);
  assert.ok(again.ok, JSON.stringify(again));
  assert.equal(again.reference, before[0].reference);
  assert.equal(again.email, "ann@example.com");
  assert.match(again.when, /Mon 11 Jan 2027, 09:00/);
  assert.equal((await bookingRows()).length, before.length, "nothing new saved");
  assert.equal(mails.length, 0, "no second email");
  assert.equal(created.length, 0, "no second calendar event");
  const otherService = await bk.createBooking(SLUG, form({ service: "hygienist-visit" }), deps);
  assert.equal((otherService as { reason: string }).reason, "taken", "a different service at that time is a new request");
  // Only for a few minutes: later it's an ordinary request for a taken time
  await patch("bookings", `id=eq.${before[0].id}`, { created_at: new Date(Date.now() - 11 * 60_000).toISOString() });
  const later = await bk.createBooking(SLUG, form(), deps);
  assert.equal((later as { reason: string }).reason, "taken");
  await patch("bookings", `id=eq.${before[0].id}`, { created_at: new Date().toISOString() });
});

test("a taken time, a time that isn't offered, or one that just got busy in the calendar is refused", async () => {
  const again = await bk.createBooking(SLUG, form({ name: "Ben", email: "ben@example.com" }), deps);
  assert.equal(again.ok, false);
  assert.equal((again as { reason: string }).reason, "taken");
  const offStep = await bk.createBooking(SLUG, form({ email: "ben@example.com", start: "2027-01-11T09:10:00.000Z" }), deps);
  assert.equal((offStep as { reason: string }).reason, "taken");
  const sunday = await bk.createBooking(SLUG, form({ email: "ben@example.com", start: "2027-01-10T14:00:00.000Z" }), deps);
  assert.equal((sunday as { reason: string }).reason, "taken");
  busy = [{ start: Date.parse("2027-01-11T09:30:00Z"), end: Date.parse("2027-01-11T10:00:00Z") }];
  const busyNow = await bk.createBooking(SLUG, form({ email: "ben@example.com", start: "2027-01-11T09:30:00.000Z" }), deps);
  assert.equal((busyNow as { reason: string }).reason, "taken");
  busy = [];
  assert.equal((await bookingRows()).length, 1, "nothing else saved");
});

test("customer details are checked, and bots filling the hidden field get nothing", async () => {
  for (const [field, value, message] of [
    ["name", " ", /name/i],
    ["email", "ann@", /email/i],
    ["phone", "call me maybe", /phone/i],
    ["service", "no-such-service", /service/i],
    ["start", "tomorrow", /time/i],
  ] as const) {
    const r = await bk.createBooking(SLUG, form({ [field]: value, start: field === "start" ? value : "2027-01-11T10:00:00.000Z" }), deps);
    assert.equal(r.ok, false, field);
    assert.equal((r as { reason: string }).reason, "invalid", field);
    assert.match((r as { message: string }).message, message);
  }
  const bot = await bk.createBooking(SLUG, { ...form({ start: "2027-01-11T10:00:00.000Z" }), _gotcha: "x" }, deps);
  assert.equal((bot as { reason: string }).reason, "spam");
  assert.equal((await bookingRows()).length, 1);
});

test("one email can't take every slot: at most 3 bookings a day", async () => {
  for (const start of ["2027-01-11T10:00:00.000Z", "2027-01-11T10:30:00.000Z"]) {
    const r = await bk.createBooking(SLUG, form({ start, email: "ANN@example.com" }), deps);
    assert.ok(r.ok, JSON.stringify(r));
  }
  const fourth = await bk.createBooking(SLUG, form({ start: "2027-01-11T11:00:00.000Z" }), deps);
  assert.equal((fourth as { reason: string }).reason, "limit");
});

test("if the calendar can't take the event, the booking still stands and the managers are told", async () => {
  createDown = true;
  const r = await bk.createBooking(SLUG, form({ start: "2027-01-12T09:00:00.000Z", email: "cat@example.com", name: "Cat" }), deps);
  createDown = false;
  assert.ok(r.ok);
  const row = (await bookingRows()).find((b) => b.reference === r.reference)!;
  assert.equal(row.status, "confirmed");
  assert.equal(row.calendar_event_id, null);
  assert.match(row.calendar_error ?? "", /Boom/);
  assert.ok((await notes(OWNER)).some((n) => /calendar/i.test(n.title) && n.body.includes("Cat")));
});

test("the customer cancels from the email link: once, and not after it has started", async () => {
  mails = [];
  removed = [];
  const r = await bk.createBooking(SLUG, form({ start: "2027-01-12T10:00:00.000Z", email: "dan@example.com", name: "Dan" }), deps);
  assert.ok(r.ok);
  const token = cancelLink(mails.find((m) => m.to === "dan@example.com")!);
  assert.equal(await bk.bookingByToken(SLUG, "wrong-token-0000000000000000000000000000"), null);
  assert.equal(await bk.bookingByToken(OTHER_SLUG, token), null, "the link only works on its own website");
  const shown = await bk.bookingByToken(SLUG, token);
  assert.equal(shown?.booking.customer_name, "Dan");
  assert.match(shown!.when, /\(Europe\/London time\)$/, "the cancel page says which time zone");

  mails = [];
  const cancelled = await bk.cancelByToken(SLUG, token, deps);
  assert.ok(cancelled.ok);
  const row = (await bookingRows()).find((b) => b.reference === r.reference)!;
  assert.equal(row.status, "cancelled");
  assert.equal(row.cancelled_by, "customer");
  assert.deepEqual(removed, [row.calendar_event_id]);
  assert.ok(mails.some((m) => m.to === "dan@example.com" && /cancelled/i.test(m.subject) && /\(Europe\/London time\)/.test(m.text)));
  assert.ok((await notes(OWNER)).some((n) => /cancelled/i.test(n.title) && n.body.includes("Dan")));
  const twice = await bk.cancelByToken(SLUG, token, deps);
  assert.equal((twice as { reason: string }).reason, "already");
  // The freed time can be booked again
  assert.ok((await bk.createBooking(SLUG, form({ start: "2027-01-12T10:00:00.000Z", email: "eve@example.com", name: "Eve" }), deps)).ok);

  const late = await bk.createBooking(SLUG, form({ start: "2027-01-12T11:00:00.000Z", email: "fay@example.com", name: "Fay" }), deps);
  assert.ok(late.ok);
  const lateToken = cancelLink(mails.find((m) => m.to === "fay@example.com")!);
  const saved = now;
  now = Date.parse("2027-01-12T11:05:00Z");
  const tooLate = await bk.cancelByToken(SLUG, lateToken, deps);
  now = saved;
  assert.equal((tooLate as { reason: string }).reason, "past");
});

test("Baba's tools: list, free times and the business cancelling, each kept to its own workspace", async () => {
  const list = await bk.runBookingTool("bookings_list", {}, scope("viewer", VIEWER));
  assert.equal(list.isError, false, list.text);
  assert.match(list.text, /Mon 11 Jan 09:00 · Check-up · Ann Lee/);
  assert.doesNotMatch(list.text, /Dan/, "cancelled bookings are left out unless asked");
  assert.match((await bk.runBookingTool("bookings_list", { include_cancelled: true }, scope())).text, /Dan.*cancelled/);
  assert.match((await bk.runBookingTool("bookings_list", {}, scope("owner", STRANGER, OTHER_WS))).text, /no booking page|No bookings/i);
  // Only the days asked for, in the page's own time zone (Fay is Tuesday 12th at 11:00)
  const monday = await bk.runBookingTool("bookings_list", { from: "2027-01-11", to: "2027-01-11" }, scope());
  assert.match(monday.text, /Ann Lee/);
  assert.doesNotMatch(monday.text, /Fay/, "Tuesday's booking isn't Monday's");
  assert.match((await bk.runBookingTool("bookings_list", { from: "2027-01-12", to: "2027-01-12" }, scope())).text, /Fay/);
  assert.match((await bk.runBookingTool("bookings_list", { from: "2027-01-13", to: "2027-01-14" }, scope())).text, /No bookings/);

  const times = await bk.runBookingTool("bookings_free_times", { service: "Hygienist visit", date: "2027-01-12" }, scope());
  assert.equal(times.isError, false, times.text);
  assert.match(times.text, /Tue 12 Jan/);

  const [ann] = await bookingRows();
  const viewer = await bk.runBookingTool("bookings_cancel", { reference: ann.reference }, scope("viewer", VIEWER));
  assert.equal(viewer.isError, true);
  const stranger = await bk.runBookingTool("bookings_cancel", { reference: ann.reference }, scope("owner", STRANGER, OTHER_WS));
  assert.equal(stranger.isError, true);
  assert.match(stranger.text, /No booking/);
  mails = [];
  removed = [];
  const done = await bk.runBookingTool("bookings_cancel", { reference: ann.reference.toLowerCase(), reason: "The dentist is ill." }, scope());
  assert.equal(done.isError, false, done.text);
  const row = (await bookingRows()).find((b) => b.id === ann.id)!;
  assert.equal(row.status, "cancelled");
  assert.equal(row.cancelled_by, "business");
  assert.deepEqual(removed, ["evt1"]);
  const mail = mails.find((m) => m.to === "ann@example.com")!;
  assert.match(mail.text, /The dentist is ill\./);
  assert.match(mail.text, new RegExp(`/book/${SLUG}`), "with a link to book again");
});

test("approval cards say exactly what will happen", async () => {
  const setupText = await bk.bookingApprovalText("bookings_setup", { site: "Smile Dental", capacity: 2 }, WS);
  assert.match(setupText, /Online booking for Smile Dental: on/);
  assert.match(setupText, /2 customers at a time/);
  const bad = await bk.bookingApprovalText("bookings_setup", { site: "Smile Dental", capacity: 0 }, WS);
  assert.match(bad, /customers at the same time/);
  const [, eveOrOther] = await bookingRows();
  const cancelText = await bk.bookingApprovalText("bookings_cancel", { reference: eveOrOther.reference, reason: "Closed for repairs" }, WS);
  assert.match(cancelText, new RegExp(`Cancel booking ${eveOrOther.reference}`));
  assert.match(cancelText, new RegExp(eveOrOther.customer_name));
  assert.match(cancelText, /Closed for repairs/);
  assert.match(cancelText, new RegExp(eveOrOther.customer_email));
});

test("a page that's switched off, or a disabled website, takes no bookings", async () => {
  await bk.runBookingTool("bookings_setup", { site: "Smile Dental", enabled: false }, scope());
  const off = await bk.createBooking(SLUG, form({ start: "2027-01-18T09:00:00.000Z", email: "gus@example.com" }), deps);
  assert.equal((off as { reason: string }).reason, "closed");
  await bk.runBookingTool("bookings_setup", { site: "Smile Dental", enabled: true }, scope());
  await patch("sites", `id=eq.${SITE}`, { status: "disabled" });
  assert.equal(await bk.loadBookingPage(SLUG), null);
  await patch("sites", `id=eq.${SITE}`, { status: "preview" });
  assert.ok(await bk.loadBookingPage(SLUG));
});

// ---- The public pages customers use (src/lib/bookings/public-pages.ts, behind /book/<slug>) ----

const page = (path: string, init?: RequestInit, ip = "198.51.100.7") =>
  new Request(`https://baba.example.test${path}`, { ...init, headers: { "x-forwarded-for": ip, ...(init?.headers ?? {}) } });
const post = (path: string, fields: Record<string, string>, ip?: string) =>
  page(path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() }, ip);

test("public pages: services, a week of times, details, booked; a second press gets the same booking", async () => {
  now = Date.parse("2027-01-10T12:00:00Z");
  busy = [];
  mails = [];
  const pp = await import("../../src/lib/bookings/public-pages");
  const BASE = `/book/${SLUG}`;

  const services = await pp.bookingPageGet(page(BASE), SLUG, deps);
  assert.equal(services.status, 200);
  assert.match(services.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  const servicesHtml = await services.text();
  assert.match(servicesHtml, /Smile Dental/);
  assert.ok(servicesHtml.includes(`href="${BASE}?service=check-up"`));
  assert.ok(servicesHtml.includes(`href="${BASE}?service=hygienist-visit"`));

  const week = await pp.bookingPageGet(page(`${BASE}?service=check-up&from=2027-01-25`), SLUG, deps);
  assert.equal(week.status, 200);
  const weekHtml = await week.text();
  assert.match(weekHtml, /Mon 25 Jan/);
  assert.match(weekHtml, /Europe\/London/);
  assert.ok(weekHtml.includes(`href="${BASE}?service=check-up&amp;start=2027-01-25T09%3A00%3A00.000Z"`));
  assert.ok(weekHtml.includes(`href="${BASE}?service=check-up&amp;from=2027-01-18"`), "the week before");
  assert.ok(weekHtml.includes(`href="${BASE}?service=check-up&amp;from=2027-02-01"`), "the week after");
  const firstWeek = await (await pp.bookingPageGet(page(`${BASE}?service=check-up`), SLUG, deps)).text();
  assert.match(firstWeek, /Sun 10 Jan/, "starts today");
  assert.doesNotMatch(firstWeek, /from=2027-01-03/, "no going back before today");
  const tooFar = await (await pp.bookingPageGet(page(`${BASE}?service=check-up&from=2028-06-01`), SLUG, deps)).text();
  assert.match(tooFar, /Sun 10 Jan/, "a week beyond the booking window shows this week");

  const unknown = await pp.bookingPageGet(page(`${BASE}?service=nope`), SLUG, deps);
  assert.equal(unknown.status, 404);
  assert.match(await unknown.text(), /isn&#39;t offered[\s\S]*service=check-up/);

  const details = await pp.bookingPageGet(page(`${BASE}?service=check-up&start=2027-01-25T09:00:00.000Z`), SLUG, deps);
  const detailsHtml = await details.text();
  assert.match(detailsHtml, /Mon 25 Jan 2027, 09:00/);
  assert.match(detailsHtml, /<form method="post" action="\/book\/smiledentalabcdefgh">/);

  const fields = { service: "check-up", start: "2027-01-25T09:00:00.000Z", name: "Dee Fox", email: "dee@example.com", phone: "", note: "", _gotcha: "" };
  const booked = await pp.bookingPagePost(post(BASE, fields), SLUG, deps);
  assert.equal(booked.status, 200);
  const bookedHtml = await booked.text();
  const row = (await bookingRows()).find((b) => b.customer_email === "dee@example.com")!;
  assert.ok(row, "saved");
  assert.equal(row.status, "confirmed");
  assert.match(bookedHtml, /Booking confirmed/);
  assert.ok(bookedHtml.includes(row.reference));
  assert.match(bookedHtml, /dee@example\.com/);
  assert.match(bookedHtml, /Please arrive 5 minutes early\./);
  assert.ok(mails.some((m) => m.to === "dee@example.com"));

  const pressedAgain = await pp.bookingPagePost(post(BASE, fields), SLUG, deps);
  assert.equal(pressedAgain.status, 200);
  assert.ok((await pressedAgain.text()).includes(row.reference));
  assert.equal((await bookingRows()).filter((b) => b.customer_email === "dee@example.com").length, 1);
});

test("public pages: a taken time shows the week again, mistakes keep what was typed, bots get a thank-you", async () => {
  const pp = await import("../../src/lib/bookings/public-pages");
  const BASE = `/book/${SLUG}`;
  const fields = { service: "check-up", start: "2027-01-25T09:00:00.000Z", name: "Eve <Ray>", email: "rae@example.com", phone: "", note: "Back pain", _gotcha: "" };

  const taken = await pp.bookingPagePost(post(BASE, fields, "198.51.100.8"), SLUG, deps);
  assert.equal(taken.status, 409);
  const takenHtml = await taken.text();
  assert.match(takenHtml, /role="alert"[^>]*>Sorry, that time isn&#39;t available any more/);
  assert.match(takenHtml, /Mon 25 Jan/, "the same week");
  assert.ok(takenHtml.includes("start=2027-01-25T09%3A30%3A00.000Z"), "the next free time is offered");
  assert.ok(!takenHtml.includes("start=2027-01-25T09%3A00%3A00.000Z"), "the taken one isn't");

  const typo = await pp.bookingPagePost(post(BASE, { ...fields, start: "2027-01-25T09:30:00.000Z", email: "rae@" }, "198.51.100.8"), SLUG, deps);
  assert.equal(typo.status, 400);
  const typoHtml = await typo.text();
  assert.match(typoHtml, /role="alert"[^>]*>Please enter a valid email address\./);
  assert.ok(typoHtml.includes('value="Eve &lt;Ray&gt;"'), "the name is kept (escaped)");
  assert.ok(typoHtml.includes(">Back pain</textarea>"), "the note is kept");
  assert.match(typoHtml, /name="start" value="2027-01-25T09:30:00.000Z"/);

  const bot = await pp.bookingPagePost(post(BASE, { ...fields, start: "2027-01-25T10:00:00.000Z", _gotcha: "spam" }, "198.51.100.8"), SLUG, deps);
  assert.equal(bot.status, 200);
  assert.match(await bot.text(), /Thank you/);
  assert.equal((await bookingRows()).filter((b) => b.customer_email === "rae@example.com").length, 0);

  const nowhere = await pp.bookingPageGet(page("/book/nosuchsiteabcdefgh"), "nosuchsiteabcdefgh", deps);
  assert.equal(nowhere.status, 404);
  const badSlug = await pp.bookingPagePost(post("/book/x", fields, "198.51.100.8"), "x", deps);
  assert.equal(badSlug.status, 404);
});

test("public pages: the cancel link asks first; the button cancels once; another website's address can't", async () => {
  const pp = await import("../../src/lib/bookings/public-pages");
  const mail = mails.find((m) => m.to === "dee@example.com")!;
  const token = cancelLink(mail);
  const link = `/book/${SLUG}/cancel?token=${token}`;

  const ask = await pp.cancelPageGet(page(link), SLUG, deps);
  assert.equal(ask.status, 200);
  const askHtml = await ask.text();
  assert.match(askHtml, /Cancel this booking\?/);
  assert.match(askHtml, /Mon 25 Jan 2027, 09:00/);
  assert.ok(askHtml.includes(`<input type="hidden" name="token" value="${token}">`));
  assert.equal((await bookingRows()).find((b) => b.customer_email === "dee@example.com")!.status, "confirmed", "opening the link cancels nothing");

  const elsewhere = await pp.cancelPageGet(page(`/book/${OTHER_SLUG}/cancel?token=${token}`), OTHER_SLUG, deps);
  assert.equal(elsewhere.status, 404);
  const elsewherePost = await pp.cancelPagePost(post(`/book/${OTHER_SLUG}/cancel`, { token }), OTHER_SLUG, deps);
  assert.equal(elsewherePost.status, 404);
  assert.equal((await bookingRows()).find((b) => b.customer_email === "dee@example.com")!.status, "confirmed");

  const done = await pp.cancelPagePost(post(`/book/${SLUG}/cancel`, { token }), SLUG, deps);
  assert.equal(done.status, 200);
  const doneHtml = await done.text();
  assert.match(doneHtml, /Booking cancelled/);
  assert.ok(doneHtml.includes(`href="/book/${SLUG}"`), "a link to book another time");
  assert.equal((await bookingRows()).find((b) => b.customer_email === "dee@example.com")!.status, "cancelled");

  const again = await pp.cancelPageGet(page(link), SLUG, deps);
  assert.match(await again.text(), /already cancelled/);
  const bad = await pp.cancelPageGet(page(`/book/${SLUG}/cancel?token=nope`), SLUG, deps);
  assert.equal(bad.status, 404);
  assert.match(await bad.text(), /isn&#39;t valid/);
});

test("public pages: too many tries from one address get a 'try again later' page", async () => {
  const pp = await import("../../src/lib/bookings/public-pages");
  const BASE = `/book/${SLUG}`;
  const bot = { service: "check-up", start: "2027-01-26T09:00:00.000Z", name: "B", email: "b@example.com", _gotcha: "x" };
  const statuses: number[] = [];
  for (let i = 0; i < 9; i++) statuses.push((await pp.bookingPagePost(post(BASE, bot, "203.0.113.50"), SLUG, deps)).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 200, 429]);
  const limited = await pp.bookingPagePost(post(BASE, bot, "203.0.113.50"), SLUG, deps);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.match(await limited.text(), /try again/i);
  assert.equal((await pp.bookingPagePost(post(BASE, bot, "203.0.113.51"), SLUG, deps)).status, 200, "another address carries on");
});

test("public pages: a booking or cancel streamed with no length, too large, is refused without reading it all", async () => {
  const pp = await import("../../src/lib/bookings/public-pages");
  const BASE = `/book/${SLUG}`;
  // 1 MB offered in 1 KB pieces, no Content-Length (Transfer-Encoding: chunked); counts what was taken
  const streamed = (path: string, ip: string) => {
    const seen = { bytes: 0, cancelled: false };
    const chunk = new Uint8Array(1024).fill(0x61);
    let left = 1024;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (left-- <= 0) return controller.close();
          seen.bytes += chunk.byteLength;
          controller.enqueue(chunk);
        },
        cancel() {
          seen.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const headers = { "x-forwarded-for": ip, "Content-Type": "application/x-www-form-urlencoded" };
    return { request: new Request(`https://baba.example.test${path}`, { method: "POST", headers, body, duplex: "half" } as RequestInit), seen };
  };

  const booking = streamed(BASE, "203.0.113.60");
  const tooLarge = await pp.bookingPagePost(booking.request, SLUG, deps);
  assert.equal(tooLarge.status, 413);
  assert.match(await tooLarge.text(), /That was too much to send/);
  assert.ok(booking.seen.bytes <= 20_000 + 1024, `took ${booking.seen.bytes} bytes`);
  assert.ok(booking.seen.cancelled, "the rest of the upload is refused");

  const cancel = streamed(`${BASE}/cancel`, "203.0.113.61");
  const refused = await pp.cancelPagePost(cancel.request, SLUG, deps);
  assert.equal(refused.status, 404);
  assert.ok(cancel.seen.bytes <= 4_000 + 1024, `took ${cancel.seen.bytes} bytes`);
  assert.ok(cancel.seen.cancelled);
});

test("the website page: link, status and upcoming bookings; owners cancel and pause there, only for their own website", async () => {
  now = Date.parse("2027-01-10T12:00:00Z");
  mails = [];
  const view = await bk.siteBookingsView(WS, SITE, deps);
  assert.ok(view);
  assert.equal(view.url, `https://baba.example.test/book/${SLUG}`);
  assert.equal(view.enabled, true);
  assert.equal(view.timeZone, "Europe/London");
  assert.deepEqual(view.services, ["Check-up: 30 min, £45", "Hygienist visit: 60 min"]);
  assert.match(view.calendar ?? "", /Google/);
  const confirmed = (await bookingRows()).filter((b) => b.status === "confirmed" && Date.parse(b.starts_at) > now);
  assert.equal(view.upcoming.length, confirmed.length);
  assert.ok(view.upcoming.length >= 3);
  assert.ok(view.upcoming.every((b, i, all) => i === 0 || all[i - 1].startsAt <= b.startsAt), "soonest first");
  const cat = view.upcoming.find((b) => b.name === "Cat")!;
  assert.match(cat.when, /Tue 12 Jan 2027, 09:00/);
  assert.equal(cat.email, "cat@example.com");
  assert.equal(cat.service, "Check-up");
  assert.equal(await bk.siteBookingsView(OTHER_WS, SITE, deps), null, "another workspace sees nothing");
  assert.equal(await bk.siteBookingsView(OTHER_WS, OTHER_SITE, deps), null, "no booking page");

  const stranger = await bk.cancelSiteBooking({ workspaceId: OTHER_WS, userId: STRANGER }, SITE, cat.id, null, deps);
  assert.equal(stranger.ok, false);
  const wrongSite = await bk.cancelSiteBooking({ workspaceId: OTHER_WS, userId: STRANGER }, OTHER_SITE, cat.id, null, deps);
  assert.equal(wrongSite.ok, false);
  assert.equal((await bookingRows()).find((b) => b.id === cat.id)!.status, "confirmed", "nothing changed");
  const done = await bk.cancelSiteBooking({ workspaceId: WS, userId: OWNER }, SITE, cat.id, "We're closed for training.", deps);
  assert.ok(done.ok, done.message);
  assert.match(done.message, /Cat/);
  const row = (await bookingRows()).find((b) => b.id === cat.id)!;
  assert.equal(row.status, "cancelled");
  assert.equal(row.cancelled_by, "business");
  assert.ok(mails.some((m) => m.to === "cat@example.com" && m.text.includes("We're closed for training.")));
  assert.equal((await bk.cancelSiteBooking({ workspaceId: WS, userId: OWNER }, SITE, cat.id, null, deps)).ok, false, "only once");
  assert.ok(!(await bk.siteBookingsView(WS, SITE, deps))!.upcoming.some((b) => b.id === cat.id));

  assert.equal((await bk.setBookingPageEnabled({ workspaceId: OTHER_WS, userId: STRANGER }, SITE, false)).ok, false);
  const paused = await bk.setBookingPageEnabled({ workspaceId: WS, userId: OWNER }, SITE, false);
  assert.ok(paused.ok, paused.message);
  assert.equal((await bk.siteBookingsView(WS, SITE, deps))!.enabled, false);
  assert.equal((await bk.createBooking(SLUG, form({ start: "2027-01-19T09:00:00.000Z", email: "hal@example.com" }), deps) as { reason: string }).reason, "closed");
  assert.ok((await bk.setBookingPageEnabled({ workspaceId: WS, userId: OWNER }, SITE, true)).ok);
  assert.equal((await bk.siteBookingsView(WS, SITE, deps))!.enabled, true);
});

test("cancelling removes the event from the calendar it went into; if it can't, owners and admins are told", async () => {
  await patch("booking_pages", `site_id=eq.${SITE}`, { calendar_account: "first@smile.example" });
  mails = [];
  const ivy = await bk.createBooking(SLUG, form({ start: "2027-01-18T09:00:00.000Z", email: "ivy@example.com", name: "Ivy" }), deps);
  assert.ok(ivy.ok, JSON.stringify(ivy));
  // The business then switches to another calendar account
  await patch("booking_pages", `site_id=eq.${SITE}`, { calendar_account: "second@smile.example" });
  calendarAccounts = [];
  removed = [];
  assert.ok((await bk.cancelByToken(SLUG, cancelLink(mails.find((m) => m.to === "ivy@example.com")!), deps)).ok);
  assert.deepEqual(calendarAccounts, ["first@smile.example"], "removed from the account the event went into");
  assert.equal(removed.length, 1);

  // The calendar won't remove it: the booking is still cancelled, and owners and admins are asked to remove it themselves
  mails = [];
  const jo = await bk.createBooking(SLUG, form({ start: "2027-01-18T10:00:00.000Z", email: "jo@example.com", name: "Jo" }), deps);
  assert.ok(jo.ok, JSON.stringify(jo));
  removeDown = true;
  try {
    assert.ok((await bk.cancelByToken(SLUG, cancelLink(mails.find((m) => m.to === "jo@example.com")!), deps)).ok);
  } finally {
    removeDown = false;
  }
  assert.equal((await bookingRows()).find((b) => b.customer_email === "jo@example.com")!.status, "cancelled");
  const note = (await notes(OWNER)).find((n) => /calendar/i.test(n.title) && n.body.includes("Jo"));
  assert.ok(note, "owners are told to remove it from the calendar");
  assert.match(note!.body, /Boom/);
  assert.ok((await notes(ADMIN)).some((n) => /calendar/i.test(n.title) && n.body.includes("Jo")), "and admins");
  await patch("booking_pages", `site_id=eq.${SITE}`, { calendar_account: null });
});
