import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  cleanSource,
  cleanVisitPath,
  isBot,
  summarizeVisits,
  visitorId,
  visitsLine,
  visitUrlFor,
  withVisitCounter,
} from "../../src/lib/sites/visits-core";
import { fillPage, previewHtml } from "../../src/lib/sites/placeholders";

const SLUG = "abcdefghijklmnop1234";

test("the counter's address sits next to the form address", () => {
  assert.equal(visitUrlFor(`https://app.example.com/api/forms/${SLUG}`), `https://app.example.com/api/visits/${SLUG}`);
  assert.equal(visitUrlFor(`/api/forms/${SLUG}`), `/api/visits/${SLUG}`);
});

test("the counter goes just before the page's last </body>, once, with no cookies or storage", () => {
  const html = "<html><head></head><body><p>Hi</p></body></html>";
  const out = withVisitCounter(html, `https://app.example.com/api/visits/${SLUG}`, "/p/x");
  assert.equal((out.match(/api\/visits\//g) ?? []).length, 2, "script and the no-script image");
  assert.ok(out.indexOf("api/visits") > out.indexOf("<p>Hi</p>") && out.indexOf("api/visits") < out.lastIndexOf("</body>"));
  assert.doesNotMatch(out, /cookie|localStorage|sessionStorage/);
  assert.match(out, /"\/p\/x"/, "the base path is taken off the page address");
  // Already there (a page filled twice): not added again
  assert.equal(withVisitCounter(out, `https://app.example.com/api/visits/${SLUG}`, "/p/x"), out);
  // No </body>: added at the end
  assert.match(withVisitCounter("<p>Hi</p>", "/api/visits/x", ""), /<p>Hi<\/p><script/);
});

test("pages get the counter when published; other files don't", () => {
  const opts = { basePath: "", formEndpoint: `https://app.example.com/api/forms/${SLUG}`, siteUrl: "https://cafe.example.com" };
  assert.match(fillPage("index.html", "<body>x</body>", opts), /api\/visits\/abcdefghijklmnop1234/);
  assert.match(fillPage("menu/index.htm", "<body>x</body>", opts), /api\/visits\//);
  assert.doesNotMatch(fillPage("app.js", 'const a = "</body>";', opts), /api\/visits/);
  assert.doesNotMatch(fillPage("data.txt", "1:x", opts), /api\/visits/);
  // Previews too
  assert.match(previewHtml("<html><head></head><body>x</body></html>", { basePath: `/p/${SLUG}`, formEndpoint: opts.formEndpoint }), /api\/visits\//);
});

test("page addresses are tidied: no query, no .html, no index, one slash", () => {
  assert.equal(cleanVisitPath("/"), "/");
  assert.equal(cleanVisitPath("/index.html"), "/");
  assert.equal(cleanVisitPath("/contact.html"), "/contact");
  assert.equal(cleanVisitPath("/menu/"), "/menu");
  assert.equal(cleanVisitPath("/menu/index.html?x=1#top"), "/menu");
  assert.equal(cleanVisitPath("//about"), "/about");
  assert.equal(cleanVisitPath("/caf%C3%A9"), "/café");
  assert.equal(cleanVisitPath(""), null);
  assert.equal(cleanVisitPath("contact"), null);
  assert.equal(cleanVisitPath("/a\u0000b"), null);
  assert.equal(cleanVisitPath("/" + "x".repeat(300))?.length, 200);
});

test("where visitors came from: the other site's name only", () => {
  assert.equal(cleanSource("www.Google.com"), "google.com");
  assert.equal(cleanSource("https://m.facebook.com/some/page?x=1"), "m.facebook.com");
  assert.equal(cleanSource("cafe.example.com", "cafe.example.com"), "", "own site");
  assert.equal(cleanSource(""), "");
  assert.equal(cleanSource("localhost"), "");
  assert.equal(cleanSource("<script>"), "");
});

test("robots and Baba's own checks aren't counted", () => {
  for (const ua of ["", "Googlebot/2.1", "Mozilla/5.0 (compatible; bingbot/2.0)", "HeadlessChrome/120", "curl/8", "facebookexternalhit/1.1", "Chrome-Lighthouse"]) assert.ok(isBot(ua), ua);
  assert.ok(!isBot("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1"));
});

test("a visitor is the same all day on one site, and can't be followed to another day or site", () => {
  const a = visitorId("secret", "2027-01-14", "site-1", "1.2.3.4", "Safari");
  assert.equal(a, visitorId("secret", "2027-01-14", "site-1", "1.2.3.4", "Safari"));
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, visitorId("secret", "2027-01-15", "site-1", "1.2.3.4", "Safari"));
  assert.notEqual(a, visitorId("secret", "2027-01-14", "site-2", "1.2.3.4", "Safari"));
  assert.notEqual(a, visitorId("secret", "2027-01-14", "site-1", "1.2.3.5", "Safari"));
  assert.notEqual(a, visitorId("other", "2027-01-14", "site-1", "1.2.3.4", "Safari"));
  assert.ok(!a.includes("1.2.3.4"));
});

const rows = [
  { day: "2027-01-12", kind: "total", key: "", views: 10, visitors: 4 },
  { day: "2027-01-13", kind: "total", key: "", views: 30, visitors: 16 },
  { day: "2027-01-12", kind: "page", key: "/", views: 6, visitors: 4 },
  { day: "2027-01-13", kind: "page", key: "/", views: 20, visitors: 15 },
  { day: "2027-01-13", kind: "page", key: "/menu", views: 9, visitors: 5 },
  { day: "2027-01-12", kind: "page", key: "/contact", views: 4, visitors: 3 },
  { day: "2027-01-13", kind: "page", key: "/contact", views: 1, visitors: 1 },
  { day: "2027-01-13", kind: "source", key: "google.com", views: 12, visitors: 7 },
  { day: "2027-01-12", kind: "source", key: "facebook.com", views: 3, visitors: 2 },
];

test("the summary: totals, busiest pages and sources, every day in the range, form messages per 100 visitors", () => {
  const s = summarizeVisits(rows, 2, { from: "2027-01-11", to: "2027-01-13" });
  assert.equal(s.visitors, 20);
  assert.equal(s.views, 40);
  assert.equal(s.formMessages, 2);
  assert.equal(s.conversion, 10);
  assert.deepEqual(s.topPages[0], { key: "/", views: 26, visitors: 19 });
  assert.deepEqual(s.topPages.map((p) => p.key), ["/", "/menu", "/contact"]);
  assert.deepEqual(s.topSources.map((p) => p.key), ["google.com", "facebook.com"]);
  assert.deepEqual(s.daily, [
    { day: "2027-01-11", visitors: 0, views: 0 },
    { day: "2027-01-12", visitors: 4, views: 10 },
    { day: "2027-01-13", visitors: 16, views: 30 },
  ]);
  assert.equal(summarizeVisits([], 0, { from: "2027-01-13", to: "2027-01-13" }).conversion, null, "no visitors: no rate");
});

test("the briefing line", () => {
  const s = summarizeVisits(rows.filter((r) => r.day === "2027-01-13"), 1, { from: "2027-01-13", to: "2027-01-13" });
  assert.equal(visitsLine("Test Cafe", s), "Test Cafe: 16 visitors, 30 page views, 1 form message. Busiest page: /. Most came from google.com.");
  assert.equal(visitsLine("Test Cafe", summarizeVisits([], 0, { from: "2027-01-13", to: "2027-01-13" })), null);
});

test("the counter address: a tiny image, never cached, and Baba's own browser checks don't load it", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/visits/[slug]/route.ts"), "utf8");
  assert.match(route, /image\/gif/);
  assert.match(route, /no-store/);
  const check = readFileSync(join(process.cwd(), "src/lib/sites/live-check.ts"), "utf8");
  assert.match(check, /VISIT_PATH/);
});
