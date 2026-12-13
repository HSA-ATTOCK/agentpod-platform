import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { describeLiveCheck, type PageReport } from "../../src/lib/sites/live-check-core";
import { fillPlaceholders, missingPageData } from "../../src/lib/sites/placeholders";
import { unpack } from "../../src/lib/sites/sites";

// Fixes for the errors seen on Admin → Errors (December 2026): Next.js page data left out of a site's
// zip, the real reason a site is broken hidden behind 3 log lines, and a form address written out in full.

const URL = "https://d123.cloudfront.net/p/abcdef0123456789ab";
const ok = (path: string, device: PageReport["device"] = "laptop"): PageReport => ({
  path,
  device,
  status: 200,
  errorScreen: false,
  blank: false,
  scriptErrors: [],
  consoleErrors: [],
  failedRequests: [],
});
const pageData = (route: string, n = 1) =>
  Array.from({ length: n }, (_, i) => `404 ${URL}${route}/__next._tree.txt?_rsc=abc${i}`).concat(`404 ${URL}${route || ""}.txt?_rsc=zz`);

test("missing Next.js page data is one line with its cause and the fix, and doesn't make the site broken", () => {
  const result = describeLiveCheck(URL, [
    { ...ok("/"), failedRequests: [...pageData(""), ...pageData("/about", 3), ...pageData("/menu", 2)] },
    { ...ok("/about"), failedRequests: pageData("/contact", 2) },
    { ...ok("/", "phone"), failedRequests: pageData("/about") },
  ]);
  assert.equal(result.broken, false);
  const lines = result.text.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(lines.length, 1, result.text);
  assert.match(lines[0], /page data/);
  assert.match(lines[0], /__next\._tree\.txt/);
  assert.match(lines[0], /whole out\/ folder/);
});

test("the reason a site is broken is listed first, so the 3 lines on Admin → Errors show it", () => {
  const result = describeLiveCheck(URL, [
    { ...ok("/"), consoleErrors: Array.from({ length: 5 }, (_, i) => `minor console message ${i}`), failedRequests: pageData("/about", 4) },
    { ...ok("/contact"), forms: [{ name: "contact", outcome: "not-connected", detail: 'action="https://elsewhere.example/x"' }] },
    { ...ok("/", "phone"), navigation: { to: "/about", moved: false, errorScreen: false, scriptErrors: [] } },
  ]);
  assert.equal(result.broken, true);
  const shown = result.text.split("\n").slice(1, 3).join("\n");
  assert.match(shown, /did nothing/);
  assert.match(shown, /contact/);
  assert.doesNotMatch(shown, /minor console message/);
  assert.equal(result.reasons.length, 2);
  assert.ok(result.reasons.every((r) => !/minor console message/.test(r)));
  const check = readFileSync(join(__dirname, "..", "..", "src", "lib", "sites", "live-check.ts"), "utf8");
  assert.match(check, /broken for visitors \(\$\{siteUrl\}\):\\n\$\{result\.reasons\.slice\(0, 4\)/);
});

const nextPage = (body: string) => `<html><head><script src="/__baba_base__/_next/static/chunks/a.js"></script></head><body>${body}<script>self.__next_f.push([1,"0:{}\\n"])</script></body></html>`;

test("a Next.js site zipped without its page data is refused at publish, with the fix", () => {
  const complete = {
    "index.html": strToU8(nextPage("Home")),
    "index.txt": strToU8("0:{}\n"),
    "__next._tree.txt": strToU8("0:{}\n"),
    "about.html": strToU8(nextPage("About")),
    "about.txt": strToU8("0:{}\n"),
    "about/__next._tree.txt": strToU8("0:{}\n"),
    "404.html": strToU8(nextPage("Not found")),
    "robots.txt": strToU8("User-agent: *"),
  };
  assert.equal(unpack(zipSync(complete)).length, 8);
  const stripped = Object.fromEntries(Object.entries(complete).filter(([name]) => !name.endsWith(".txt") || name === "robots.txt"));
  assert.throws(() => unpack(zipSync(stripped)), (e: Error) => /page data/.test(e.message) && /about\.txt/.test(e.message) && /zip -qr/.test(e.message));
  // Plain HTML sites have no page data to miss
  assert.equal(unpack(zipSync({ "index.html": strToU8("<h1>Hi</h1>"), "about.html": strToU8("<h1>About</h1>") })).length, 2);
});

test("which pages miss their page data", () => {
  const pages = [
    { path: "index.html", html: nextPage("x") },
    { path: "about.html", html: nextPage("x") },
    { path: "team/index.html", html: nextPage("x") },
    { path: "404.html", html: nextPage("x") },
    { path: "_not-found.html", html: nextPage("x") },
    { path: "plain.html", html: "<h1>plain</h1>" },
  ];
  assert.deepEqual(missingPageData(pages, ["index.txt", "about/__next._tree.txt", "team/index.txt"]), []);
  assert.deepEqual(missingPageData(pages, ["robots.txt"]), ["index.txt", "about.txt", "team/index.txt"]);
});

test("a form address written out in full for this site is fixed to the real one when the site is served", () => {
  const opts = { basePath: "/p/b2cd9f9e5ea70a71b93d850e", formEndpoint: "https://baba.example.com/api/forms/b2cd9f9e5ea70a71b93d850e" };
  const html = '<form action="https://d2boik4dr2ej1o.cloudfront.net/api/forms/b2cd9f9e5ea70a71b93d850e" method="post"></form><form action="/api/forms/b2cd9f9e5ea70a71b93d850e"></form>';
  const filled = fillPlaceholders(html, opts);
  assert.equal(filled.split(opts.formEndpoint).length - 1, 2, filled);
  assert.doesNotMatch(filled, /d2boik4dr2ej1o/);
  // Another site's address, or a longer slug, is left alone (the check reports those)
  const other = '<form action="https://x.example/api/forms/b2cd9f9e5ea70a71b93d850eff"></form><form action="https://x.example/api/forms/zzzz"></form>';
  assert.equal(fillPlaceholders(other, opts), other);
  // Inside Next.js page data the text lengths stay right
  const flight = `0:["$","form",null,{"action":"https://d2boik4dr2ej1o.cloudfront.net/api/forms/b2cd9f9e5ea70a71b93d850e"}]\n1:T10,${"/api/forms/b2cd9f9e5ea70a71b93d850e".slice(0, 16)}\n`;
  assert.match(fillPlaceholders(flight, opts), /"action":"https:\/\/baba\.example\.com\/api\/forms\/b2cd9f9e5ea70a71b93d850e"/);
});
