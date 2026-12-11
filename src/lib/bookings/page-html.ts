/**
 * The booking pages customers see on Baba's own address (/book/<slug>): pick a service, pick a free time, give
 * your details, done; and the page a cancel link opens. Plain HTML and CSS with no scripts at all (the
 * Content-Security-Policy allows none), so they load fast on any phone. Everything the business or a customer
 * typed is escaped here. Pure (no database), so it's tested directly (tests/unit/bookings-pages.test.ts).
 */

import { escape } from "@/lib/email/layout";
import type { DayTimes } from "./bookings";
import { durationText, type BookingService } from "./rules";

const STYLE = `
:root{--bg:#f6f6f7;--card:#fff;--text:#18181b;--muted:#5b5b66;--line:#e4e4e7;--accent:#1d4ed8;--accent-text:#fff;--soft:#eef2ff;--bad:#b91c1c;--bad-bg:#fef2f2}
@media (prefers-color-scheme:dark){:root{--bg:#111113;--card:#1c1c1f;--text:#f4f4f5;--muted:#a1a1aa;--line:#33333a;--accent:#93b4ff;--accent-text:#0b1020;--soft:#1e2540;--bad:#fca5a5;--bad-bg:#3b1414}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:600px;margin:0 auto;padding:24px 16px 48px}
header{margin-bottom:16px}
header p{margin:0;color:var(--muted);font-size:14px}
h1{font-size:24px;line-height:1.25;margin:2px 0 0}
h2{font-size:17px;margin:0 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;margin:12px 0}
.muted{color:var(--muted);font-size:14px}
a{color:var(--accent)}
a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.service{display:block;text-decoration:none;color:inherit;border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:10px 0;background:var(--card)}
.service:hover{border-color:var(--accent)}
.service strong{display:block;font-size:17px;color:var(--accent)}
.times{display:flex;flex-wrap:wrap;gap:8px;margin:0;padding:0;list-style:none}
.times a{display:inline-block;min-width:84px;min-height:44px;padding:10px 12px;text-align:center;border:1px solid var(--accent);border-radius:10px;text-decoration:none;font-weight:600;background:var(--soft)}
.nav{display:flex;justify-content:space-between;gap:12px;margin-top:16px}
.nav a{min-height:44px;display:inline-flex;align-items:center}
.alert{border-radius:10px;padding:12px 14px;margin:12px 0;background:var(--bad-bg);color:var(--bad);font-weight:600}
label{display:block;font-weight:600;margin:14px 0 4px}
label span{font-weight:400;color:var(--muted)}
input,textarea{width:100%;font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:11px 12px;min-height:44px}
textarea{min-height:96px;resize:vertical}
button{margin-top:18px;width:100%;min-height:48px;border:0;border-radius:12px;background:var(--accent);color:var(--accent-text);font:inherit;font-weight:700;cursor:pointer}
.trap{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:6px 14px}
dt{color:var(--muted)}
dd{margin:0;font-weight:600}
`;

/** A whole page: the business's name on top, no scripts, never indexed, nothing sent on as the referrer. */
export function bookingDocument(p: { business: string; title: string; body: string }) {
  const business = escape(p.business);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${escape(p.title)} · ${business}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header><p>${business}</p><h1>${escape(p.title)}</h1></header>
${p.body}
</main>
</body>
</html>`;
}

/** The answer for a page: not cached, not indexed, no scripts, can't be put in a frame. */
export function htmlResponse(html: string, status = 200, extra: Record<string, string> = {}) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      ...extra,
    },
  });
}

const href = (base: string, params: Record<string, string>) => {
  const query = Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");
  return escape(query ? `${base}?${query}` : base);
};

const alert = (message?: string) => (message ? `<p class="alert" role="alert">${escape(message)}</p>` : "");

const serviceFacts = (s: BookingService) => [durationText(s.minutes), s.price].filter(Boolean).map((x) => escape(String(x))).join(" · ");

/** Step 1: the services to choose from. */
export function servicesHtml(p: { base: string; services: BookingService[]; notice?: string }) {
  const items = p.services
    .map(
      (s) =>
        `<a class="service" href="${href(p.base, { service: s.id })}"><strong>${escape(s.name)}</strong><span class="muted">${serviceFacts(s)}</span>${
          s.description ? `<br><span>${escape(s.description)}</span>` : ""
        }</a>`,
    )
    .join("\n");
  return `${alert(p.notice)}<p class="muted">Pick what you'd like to book.</p>\n${items}`;
}

/** Step 2: a week of free times for one service. */
export function timesHtml(p: {
  base: string;
  service: BookingService;
  days: DayTimes[];
  timeZone: string;
  prevFrom: string | null;
  nextFrom: string | null;
  otherServices: boolean;
  error?: string;
}) {
  const any = p.days.some((d) => d.slots.length);
  const dayCards = p.days
    .map((d) => {
      const times = d.slots.length
        ? `<ul class="times">${d.slots.map((t) => `<li><a href="${href(p.base, { service: p.service.id, start: new Date(t.start).toISOString() })}">${escape(t.label)}</a></li>`).join("")}</ul>`
        : `<p class="muted">No free times</p>`;
      return `<section class="card"><h2>${escape(d.label)}</h2>${times}</section>`;
    })
    .join("\n");
  const prev = p.prevFrom ? `<a href="${href(p.base, { service: p.service.id, from: p.prevFrom })}">← Earlier</a>` : "<span></span>";
  const next = p.nextFrom ? `<a href="${href(p.base, { service: p.service.id, from: p.nextFrom })}">Later →</a>` : "<span></span>";
  return `${alert(p.error)}<div class="card"><strong>${escape(p.service.name)}</strong> <span class="muted">${serviceFacts(p.service)}</span>${
    p.otherServices ? `<br><a href="${href(p.base, {})}">Choose a different service</a>` : ""
  }</div>
<p class="muted">Pick a time. Times are in ${escape(p.timeZone)} time.</p>
${any ? "" : `<p class="card">No free times this week.${p.nextFrom ? " Try the next week." : ""}</p>`}
${dayCards}
<nav class="nav" aria-label="Weeks">${prev}${next}</nav>`;
}

export type DetailValues = { name?: string; email?: string; phone?: string; note?: string };

/** Step 3: the customer's details. The hidden "_gotcha" field catches bots (people never see it). */
export function detailsHtml(p: { base: string; service: BookingService; when: string; start: string; timeZone: string; error?: string; values?: DetailValues }) {
  const v = p.values ?? {};
  const value = (x?: string) => escape(x ?? "");
  return `${alert(p.error)}<div class="card"><dl><dt>Booking</dt><dd>${escape(p.service.name)}</dd><dt>When</dt><dd>${escape(p.when)}</dd></dl>
<p class="muted">Times are in ${escape(p.timeZone)} time. <a href="${href(p.base, { service: p.service.id })}">Pick another time</a></p></div>
<form method="post" action="${escape(p.base)}">
<input type="hidden" name="service" value="${escape(p.service.id)}">
<input type="hidden" name="start" value="${escape(p.start)}">
<div class="trap" aria-hidden="true"><label for="gotcha">Leave this empty</label><input id="gotcha" type="text" name="_gotcha" value="" tabindex="-1" autocomplete="off"></div>
<label for="name">Your name</label>
<input id="name" type="text" name="name" value="${value(v.name)}" maxlength="100" autocomplete="name" required>
<label for="email">Email <span>(your confirmation goes here)</span></label>
<input id="email" type="email" name="email" value="${value(v.email)}" maxlength="200" autocomplete="email" required>
<label for="phone">Phone <span>(optional)</span></label>
<input id="phone" type="tel" name="phone" value="${value(v.phone)}" maxlength="40" autocomplete="tel">
<label for="note">Anything we should know? <span>(optional)</span></label>
<textarea id="note" name="note" maxlength="1000">${value(v.note)}</textarea>
<button type="submit">Confirm booking</button>
</form>`;
}

/** Booked. */
export function doneHtml(p: { reference: string; service: string; when: string; email: string; note: string | null }) {
  return `<div class="card"><h2>Booking confirmed</h2><dl><dt>What</dt><dd>${escape(p.service)}</dd><dt>When</dt><dd>${escape(p.when)}</dd><dt>Reference</dt><dd>${escape(p.reference)}</dd></dl>
<p>We've sent the details to <strong>${escape(p.email)}</strong>. The email has a link to cancel if you can't make it.</p>${p.note ? `<p>${escape(p.note)}</p>` : ""}</div>`;
}

/** A message on its own (not available, too many tries, cancelled…), with an optional link. */
export function messageHtml(p: { title: string; message: string; link?: { href: string; text: string } }) {
  return `<div class="card"><h2>${escape(p.title)}</h2><p>${escape(p.message)}</p>${p.link ? `<p><a href="${escape(p.link.href)}">${escape(p.link.text)}</a></p>` : ""}</div>`;
}

/**
 * Opening a cancel link only asks; the booking is cancelled when the customer presses the button. (Email
 * scanners open links on their own, and must never cancel anything.)
 */
export function cancelConfirmHtml(p: { action: string; token: string; service: string; when: string; reference: string }) {
  return `<div class="card"><h2>Cancel this booking?</h2><dl><dt>What</dt><dd>${escape(p.service)}</dd><dt>When</dt><dd>${escape(p.when)}</dd><dt>Reference</dt><dd>${escape(p.reference)}</dd></dl>
<form method="post" action="${escape(p.action)}">
<input type="hidden" name="token" value="${escape(p.token)}">
<button type="submit">Yes, cancel it</button>
</form>
<p class="muted">Want to keep it? Just close this page.</p></div>`;
}
