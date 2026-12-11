import { test } from "node:test";
import assert from "node:assert/strict";
import { createCalendarApi, CalendarError } from "../../src/lib/bookings/calendar-api";

type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown };
function fakeFetch(replies: ((call: Call) => { status?: number; json?: unknown })[]) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const call: Call = { url: String(input), method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)](call);
    const status = reply.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(reply.json ?? {}), { status });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const from = Date.parse("2027-01-11T00:00:00Z");
const to = Date.parse("2027-01-18T00:00:00Z");

test("Google: busy times skip free, cancelled and declined events; all-day events use the business's time zone; pages are followed", async () => {
  const { fetch, calls } = fakeFetch([
    () => ({
      json: {
        items: [
          { id: "a", status: "confirmed", start: { dateTime: "2027-01-11T09:00:00Z" }, end: { dateTime: "2027-01-11T10:00:00Z" } },
          { id: "free", status: "confirmed", transparency: "transparent", start: { dateTime: "2027-01-11T11:00:00Z" }, end: { dateTime: "2027-01-11T12:00:00Z" } },
          { id: "gone", status: "cancelled", start: { dateTime: "2027-01-11T13:00:00Z" }, end: { dateTime: "2027-01-11T14:00:00Z" } },
          { id: "no", status: "confirmed", attendees: [{ self: true, responseStatus: "declined" }], start: { dateTime: "2027-01-11T15:00:00Z" }, end: { dateTime: "2027-01-11T16:00:00Z" } },
        ],
        nextPageToken: "p2",
      },
    }),
    () => ({ json: { items: [{ id: "holiday", status: "confirmed", start: { date: "2027-01-12" }, end: { date: "2027-01-13" } }] } }),
  ]);
  const api = createCalendarApi("google", "tok", { fetch });
  const busy = await api.busy(from, to, "Asia/Karachi");
  assert.deepEqual(busy, [
    { id: "a", start: Date.parse("2027-01-11T09:00:00Z"), end: Date.parse("2027-01-11T10:00:00Z") },
    // Midnight to midnight in Karachi (UTC+5)
    { id: "holiday", start: Date.parse("2027-01-11T19:00:00Z"), end: Date.parse("2027-01-12T19:00:00Z") },
  ]);
  const first = new URL(calls[0].url);
  assert.equal(first.origin + first.pathname, "https://www.googleapis.com/calendar/v3/calendars/primary/events");
  assert.equal(first.searchParams.get("timeMin"), "2027-01-11T00:00:00.000Z");
  assert.equal(first.searchParams.get("timeMax"), "2027-01-18T00:00:00.000Z");
  assert.equal(first.searchParams.get("singleEvents"), "true");
  assert.equal(calls[0].headers.authorization, "Bearer tok");
  assert.equal(new URL(calls[1].url).searchParams.get("pageToken"), "p2");
});

test("Google: adding and removing a booking's event, without emailing anyone", async () => {
  const { fetch, calls } = fakeFetch([() => ({ json: { id: "evt9" } }), () => ({ status: 204 }), () => ({ status: 410 })]);
  const api = createCalendarApi("google", "tok", { fetch });
  const id = await api.create({ title: "Check-up: Ann Lee", details: "Email: ann@example.com", start: Date.parse("2027-01-11T09:00:00Z"), end: Date.parse("2027-01-11T09:30:00Z"), timeZone: "Europe/London" });
  assert.equal(id, "evt9");
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].url, /calendars\/primary\/events\?sendUpdates=none$/);
  assert.deepEqual(calls[0].body, {
    summary: "Check-up: Ann Lee",
    description: "Email: ann@example.com",
    start: { dateTime: "2027-01-11T09:00:00.000Z", timeZone: "Europe/London" },
    end: { dateTime: "2027-01-11T09:30:00.000Z", timeZone: "Europe/London" },
  });
  await api.remove("evt9");
  assert.equal(calls[1].method, "DELETE");
  assert.match(calls[1].url, /events\/evt9\?sendUpdates=none$/);
  // Already deleted in the calendar: fine
  await api.remove("evt9");
});

test("Microsoft: busy times from calendarView in UTC; free and cancelled events skipped", async () => {
  const { fetch, calls } = fakeFetch([
    () => ({
      json: {
        value: [
          { id: "m1", showAs: "busy", isCancelled: false, start: { dateTime: "2027-01-11T09:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2027-01-11T10:00:00.0000000", timeZone: "UTC" } },
          { id: "m2", showAs: "free", isCancelled: false, start: { dateTime: "2027-01-11T11:00:00.0000000" }, end: { dateTime: "2027-01-11T12:00:00.0000000" } },
          { id: "m3", showAs: "oof", isCancelled: false, start: { dateTime: "2027-01-12T00:00:00.0000000" }, end: { dateTime: "2027-01-13T00:00:00.0000000" } },
          { id: "m4", showAs: "busy", isCancelled: true, start: { dateTime: "2027-01-11T13:00:00.0000000" }, end: { dateTime: "2027-01-11T14:00:00.0000000" } },
          { id: "m5", showAs: "tentative", isCancelled: false, start: { dateTime: "2027-01-11T15:00:00.0000000" }, end: { dateTime: "2027-01-11T15:30:00.0000000" } },
        ],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/calendarView?$skiptoken=x",
      },
    }),
    () => ({ json: { value: [] } }),
  ]);
  const busy = await createCalendarApi("microsoft", "tok", { fetch }).busy(from, to, "Europe/London");
  assert.deepEqual(busy.map((b) => b.id), ["m1", "m3", "m5"]);
  assert.equal(busy[0].start, Date.parse("2027-01-11T09:00:00Z"));
  const first = new URL(calls[0].url);
  assert.equal(first.origin + first.pathname, "https://graph.microsoft.com/v1.0/me/calendarView");
  assert.equal(first.searchParams.get("startDateTime"), "2027-01-11T00:00:00.000Z");
  assert.equal(calls[0].headers.prefer, 'outlook.timezone="UTC"');
  assert.equal(calls[1].url, "https://graph.microsoft.com/v1.0/me/calendarView?$skiptoken=x");
});

test("Microsoft: adding and removing a booking's event", async () => {
  const { fetch, calls } = fakeFetch([() => ({ json: { id: "ms9" } }), () => ({ status: 404 })]);
  const api = createCalendarApi("microsoft", "tok", { fetch });
  assert.equal(await api.create({ title: "Cut: Ben", details: "Phone: 07700 900123", start: Date.parse("2027-01-11T09:00:00Z"), end: Date.parse("2027-01-11T09:45:00Z"), timeZone: "Europe/London" }), "ms9");
  assert.deepEqual(calls[0].body, {
    subject: "Cut: Ben",
    body: { contentType: "Text", content: "Phone: 07700 900123" },
    start: { dateTime: "2027-01-11T09:00:00.000", timeZone: "UTC" },
    end: { dateTime: "2027-01-11T09:45:00.000", timeZone: "UTC" },
    showAs: "busy",
  });
  await api.remove("ms9");
  assert.equal(calls[1].method, "DELETE");
  assert.equal(calls[1].url, "https://graph.microsoft.com/v1.0/me/events/ms9");
});

test("errors say what to do in plain words", async () => {
  const expired = createCalendarApi("google", "tok", { fetch: fakeFetch([() => ({ status: 401, json: { error: { message: "Invalid Credentials" } } })]).fetch });
  await assert.rejects(expired.busy(from, to, "UTC"), (e: unknown) => e instanceof CalendarError && /Google.*reconnect/i.test(e.message));
  const scope = createCalendarApi("google", "tok", { fetch: fakeFetch([() => ({ status: 403, json: { error: { message: "Request had insufficient authentication scopes." } } })]).fetch });
  await assert.rejects(scope.busy(from, to, "UTC"), /permission/i);
  const ms = createCalendarApi("microsoft", "tok", { fetch: fakeFetch([() => ({ status: 500, json: { error: { message: "Boom" } } })]).fetch });
  await assert.rejects(ms.create({ title: "x", details: "", start: from, end: to, timeZone: "UTC" }), /Microsoft.*Boom/);
  // A calendar with thousands of events in a week: stop after a few pages rather than loop forever
  const many = fakeFetch([() => ({ json: { items: [], nextPageToken: "again" } })]);
  await createCalendarApi("google", "tok", { fetch: many.fetch }).busy(from, to, "UTC");
  assert.ok(many.calls.length <= 5);
});
