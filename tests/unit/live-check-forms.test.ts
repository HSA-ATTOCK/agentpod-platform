import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

/**
 * The link check's form test, end to end in a real Chromium: a small website on one local address
 * and a stand-in for Baba's form service on another. Each form is filled in and sent like a visitor.
 */
const CHROME = "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
process.env.CHROMIUM_PATH = CHROME;
process.env.SUPABASE_SECRET_KEY = "test-secret-for-the-form-check";
const SLUG = "abcdef0123456789ab";

type Received = { body: string; marked: boolean };
const received: Received[] = [];
let site: Server;
let app: Server;
let siteUrl = "";
let endpoint = "";

const form = (name: string, next: string, extra = "") => `<form method="post" action="ENDPOINT">
  <input type="hidden" name="_form" value="${name}"><input type="hidden" name="_next" value="${next}">
  <input type="text" name="_gotcha" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px">
  <label>Name <input name="name" required></label><label>Email <input type="email" name="email" required></label>
  <label>Phone <input type="tel" name="phone"></label><label>Date <input type="date" name="date" required></label>
  <label>Guests <select name="guests" required><option value="">Choose</option><option value="2">2</option></select></label>
  <label>Message <textarea name="message" required></textarea></label>${extra}
  <button>Send</button></form>`;

const pages: Record<string, string> = {
  "/": `<h1>Bean and Brew</h1><p>Fresh coffee and cake every day in the middle of town.</p><a href="/contact">Contact</a>`,
  "/contact": `<h1>Contact us</h1>${form("contact", "thank-you")}`,
  // Sends to a thank-you page that doesn't exist
  "/booking": `<h1>Book a table</h1>${form("booking", "booked")}`,
  // Its script stops the form from being sent at all
  "/order": `<h1>Order</h1>${form("order", "thank-you")}<script>document.forms[0].addEventListener("submit", (e) => e.preventDefault());</script>`,
  // The placeholder was never filled in
  "/quote": `<h1>Quote</h1><form method="post" action="__BABA_FORM_ENDPOINT__"><input type="hidden" name="_form" value="quote"><input name="name"><button>Send</button></form>`,
  "/thank-you": `<h1>Thanks!</h1><p>We've got your message and will reply soon.</p>`,
};
const FILES = ["index.html", "contact.html", "booking.html", "order.html", "quote.html", "thank-you.html"];

before(async () => {
  const { verifySiteCheckToken, SITE_CHECK_HEADER } = await import("../../src/lib/sites/site-check-token");
  app = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== `/api/forms/${SLUG}`) return void res.writeHead(404).end();
      const marked = verifySiteCheckToken(SLUG, req.headers[SITE_CHECK_HEADER] as string | undefined);
      received.push({ body, marked });
      const next = new URLSearchParams(body).get("_next");
      res.writeHead(303, { Location: `${siteUrl}/${next}?ref=K7Q2MX` }).end();
    });
  });
  site = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0].replace(/\/$/, "") || "/";
    const html = pages[path];
    if (!html) return void res.writeHead(404, { "Content-Type": "text/html" }).end("<h1>Not found</h1>");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><html><body>${html.split("ENDPOINT").join(endpoint)}</body></html>`);
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api/forms/${SLUG}`;
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});

after(() => {
  site?.close();
  app?.close();
});

test("each form gets one test message like a visitor's, and broken ones are reported", { skip: !existsSync(CHROME) }, async () => {
  const { checkLiveSite } = await import("../../src/lib/sites/live-check");
  const { siteCheckToken } = await import("../../src/lib/sites/site-check-token");
  const result = await checkLiveSite(siteUrl, FILES, undefined, { endpoint, token: () => siteCheckToken(SLUG) });

  // Two forms reached the form service (the order form's script stops it), each marked as Baba's test, filled in like a visitor would
  assert.equal(received.length, 2, JSON.stringify(received));
  assert.ok(received.every((r) => r.marked), "every message carries a valid test mark");
  const contact = new URLSearchParams(received.find((r) => r.body.includes("_form=contact"))!.body);
  assert.equal(contact.get("_gotcha"), "", "the spam trap stays empty");
  assert.equal(contact.get("email"), "site-check@example.com");
  assert.match(contact.get("date") ?? "", /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(contact.get("guests"), "2");
  assert.ok(contact.get("message"));

  assert.equal(result.broken, true);
  assert.match(result.text, /sent a test message through/);
  assert.match(result.text, /visitors land on a page that doesn't exist \(\/booked \(404\)\)/);
  assert.match(result.text, /pressing the send button of the "order" form did nothing/);
  assert.match(result.text, /the "quote" form isn't connected to Baba/);
  assert.doesNotMatch(result.text, /"contact" form/, "the working form has no problem listed");
});
