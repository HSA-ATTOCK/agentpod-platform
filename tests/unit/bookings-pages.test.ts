import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bookingDocument,
  cancelConfirmHtml,
  detailsHtml,
  doneHtml,
  htmlResponse,
  messageHtml,
  servicesHtml,
  timesHtml,
} from "../../src/lib/bookings/page-html";
import type { BookingService } from "../../src/lib/bookings/rules";

// The booking pages customers see (src/lib/bookings/page-html.ts): plain HTML with no scripts. Everything the
// business or a customer typed is escaped, because it ends up on a public page on Baba's own address.

const BASE = "/book/abcdefghijklmnop";
const checkUp: BookingService = { id: "check-up", name: "Check-up", minutes: 30, price: "£40", description: "A quick look" };
const nasty: BookingService = { id: 'x"><script>', name: "<img src=x onerror=alert(1)>", minutes: 90, price: null, description: null };
const noScripts = (html: string) => assert.doesNotMatch(html, /<script|<img|onerror=alert\(1\)>/i);

test("every page is a whole document with no scripts, not indexed, and the business name escaped", async () => {
  const html = bookingDocument({ business: "<b>Ann & Co</b>", title: "Book <now>", body: "<p>Hello</p>" });
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.match(html, /<title>Book &lt;now&gt; · &lt;b&gt;Ann &amp; Co&lt;\/b&gt;<\/title>/);
  assert.ok(html.includes("<p>Hello</p>"), "the body is placed as given (it's built from escaped parts)");
  assert.doesNotMatch(html, /<b>Ann/);
  assert.doesNotMatch(html, /<script/i);

  const response = htmlResponse(html, 409);
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const csp = response.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /script-src/, "no scripts are allowed at all");
  assert.equal(await response.text(), html);
});

test("services: one link per service with its length and price; names can't add HTML", () => {
  const html = servicesHtml({ base: BASE, services: [checkUp, nasty] });
  assert.ok(html.includes(`href="${BASE}?service=check-up"`));
  assert.match(html, /Check-up/);
  assert.match(html, /30 minutes/);
  assert.match(html, /£40/);
  assert.match(html, /A quick look/);
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes(`href="${BASE}?service=x%22%3E%3Cscript%3E"`));
  assert.match(html, /90 minutes/);
  noScripts(html);
});

const MON_9 = Date.parse("2027-01-11T09:00:00Z");
const days = [
  { date: "2027-01-11", label: "Mon 11 Jan", slots: [{ start: MON_9, label: "09:00" }, { start: MON_9 + 1_800_000, label: "09:30" }] },
  { date: "2027-01-12", label: "Tue 12 Jan", slots: [] },
];

test("times: free times are links, a full day says so, the time zone is named, and the week can be moved", () => {
  const html = timesHtml({ base: BASE, service: checkUp, days, timeZone: "Europe/London", prevFrom: "2027-01-04", nextFrom: "2027-01-18", otherServices: true });
  assert.ok(html.includes(`href="${BASE}?service=check-up&amp;start=2027-01-11T09%3A00%3A00.000Z"`), html);
  assert.ok(html.includes(`href="${BASE}?service=check-up&amp;start=2027-01-11T09%3A30%3A00.000Z"`));
  assert.match(html, />09:00</);
  assert.match(html, /Mon 11 Jan/);
  assert.match(html, /Tue 12 Jan[\s\S]*No free times/);
  assert.match(html, /Europe\/London/);
  assert.ok(html.includes(`href="${BASE}?service=check-up&amp;from=2027-01-04"`), "earlier week");
  assert.ok(html.includes(`href="${BASE}?service=check-up&amp;from=2027-01-18"`), "later week");
  assert.ok(html.includes(`href="${BASE}"`), "back to the list of services");

  const first = timesHtml({ base: BASE, service: checkUp, days, timeZone: "Europe/London", prevFrom: null, nextFrom: null, otherServices: false });
  assert.doesNotMatch(first, /from=/, "no earlier or later week to go to");
  assert.ok(!first.includes(`href="${BASE}"`), "only one service: no list to go back to");

  const full = timesHtml({ base: BASE, service: checkUp, days: [{ ...days[1] }], timeZone: "Europe/London", prevFrom: null, nextFrom: "2027-01-18", otherServices: false });
  assert.match(full, /No free times this week/);

  const taken = timesHtml({ base: BASE, service: nasty, days, timeZone: "Europe/London", prevFrom: null, nextFrom: null, otherServices: true, error: "<b>Sorry</b>" });
  assert.match(taken, /role="alert"[^>]*>&lt;b&gt;Sorry&lt;\/b&gt;/);
  assert.ok(taken.includes("service=x%22%3E%3Cscript%3E&amp;start="));
  noScripts(taken);
});

test("details form: posts to the page, keeps the choice in hidden fields, has the bot trap, and fills values back safely", () => {
  const html = detailsHtml({
    base: BASE,
    service: checkUp,
    when: "Mon 11 Jan 2027, 09:00",
    start: "2027-01-11T09:00:00.000Z",
    timeZone: "Europe/London",
    error: "Please enter your name.",
    values: { name: '"><script>alert(1)</script>', email: "ann@example.com", phone: "", note: "</textarea><script>alert(2)</script>" },
  });
  assert.match(html, /<form method="post" action="\/book\/abcdefghijklmnop">/);
  assert.match(html, /<input type="hidden" name="service" value="check-up">/);
  assert.match(html, /<input type="hidden" name="start" value="2027-01-11T09:00:00.000Z">/);
  assert.match(html, /Mon 11 Jan 2027, 09:00/);
  assert.match(html, /Europe\/London/);
  assert.match(html, /role="alert"[^>]*>Please enter your name\./);
  // The bot trap: hidden from people and screen readers, never filled in by the browser
  assert.match(html, /<div class="trap" aria-hidden="true">[\s\S]*?<input[^>]*name="_gotcha"[^>]*tabindex="-1"[^>]*autocomplete="off"/);
  assert.match(html, /<input[^>]*name="name"[^>]*required/);
  assert.match(html, /<input[^>]*type="email"[^>]*name="email"[^>]*required/);
  assert.match(html, /<input[^>]*type="tel"[^>]*name="phone"/);
  assert.doesNotMatch(html, /<input[^>]*name="phone"[^>]*required/);
  assert.match(html, /<textarea[^>]*name="note"[^>]*maxlength="1000"/);
  assert.ok(html.includes('value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'));
  assert.ok(html.includes("&lt;/textarea&gt;&lt;script&gt;alert(2)&lt;/script&gt;</textarea>"));
  assert.ok(html.includes(`href="${BASE}?service=check-up"`), "pick another time");
  noScripts(html);
});

test("done page: the reference, service, time, where the email went, and the business's note", () => {
  const html = doneHtml({ reference: "K7Q2MX", service: "Check-up", when: "Mon 11 Jan 2027, 09:00", email: "ann@example.com", note: "Please arrive <10 minutes> early." });
  assert.match(html, /Booking confirmed/);
  assert.match(html, /K7Q2MX/);
  assert.match(html, /Check-up/);
  assert.match(html, /Mon 11 Jan 2027, 09:00/);
  assert.match(html, /ann@example\.com/);
  assert.ok(html.includes("Please arrive &lt;10 minutes&gt; early."));
  const plain = doneHtml({ reference: "K7Q2MX", service: "Check-up", when: "Mon", email: "a@b.co", note: null });
  assert.doesNotMatch(plain, /null/);
});

test("cancel: the link only shows a question; cancelling needs the button, which posts the token back", () => {
  const html = cancelConfirmHtml({ action: `${BASE}/cancel`, token: 'tok"en', service: "<i>Check-up</i>", when: "Mon 11 Jan 2027, 09:00", reference: "K7Q2MX" });
  assert.match(html, /<form method="post" action="\/book\/abcdefghijklmnop\/cancel">/);
  assert.ok(html.includes('<input type="hidden" name="token" value="tok&quot;en">'));
  assert.match(html, /<button[^>]*type="submit"[^>]*>Yes, cancel it<\/button>/);
  assert.ok(html.includes("&lt;i&gt;Check-up&lt;/i&gt;"));
  assert.match(html, /K7Q2MX/);

  const message = messageHtml({ title: "Cancelled <ok>", message: "Your booking is cancelled & the time is free.", link: { href: `${BASE}?x="1"`, text: "Book <again>" } });
  assert.match(message, /Cancelled &lt;ok&gt;/);
  assert.match(message, /cancelled &amp; the time/);
  assert.ok(message.includes(`href="${BASE}?x=&quot;1&quot;"`));
  assert.match(message, />Book &lt;again&gt;</);
  noScripts(message);
});
