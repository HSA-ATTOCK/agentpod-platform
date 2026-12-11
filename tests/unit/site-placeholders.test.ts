import assert from "node:assert/strict";
import { test } from "node:test";
import { fillPlaceholders, hasPlaceholders, missingBasePath } from "../../src/lib/sites/placeholders";

const page =
  '<a href="/__baba_base__">Home</a><a href="/__baba_base__/about">About</a><a href=\'/__baba_base__#top\'>Top</a>' +
  '<script src="/__baba_base__/_next/static/chunks/a.js"></script><form action="__BABA_FORM_ENDPOINT__"></form>';
const js = 'let d="/__baba_base__";function f(a){return(0,d.pathHasPrefix)(a,"/__baba_base__")}';

test("preview: the base path becomes /preview/<slug>", () => {
  const opts = { basePath: "/preview/abc", formEndpoint: "/api/forms/abc" };
  assert.equal(
    fillPlaceholders(page, opts),
    '<a href="/preview/abc">Home</a><a href="/preview/abc/about">About</a><a href=\'/preview/abc#top\'>Top</a>' +
      '<script src="/preview/abc/_next/static/chunks/a.js"></script><form action="/api/forms/abc"></form>',
  );
  assert.equal(fillPlaceholders(js, opts), 'let d="/preview/abc";function f(a){return(0,d.pathHasPrefix)(a,"/preview/abc")}');
});

test("live site: the base path is removed, but home links stay '/'", () => {
  const opts = { basePath: "", formEndpoint: "https://app.example.com/api/forms/abc" };
  assert.equal(
    fillPlaceholders(page, opts),
    '<a href="/">Home</a><a href="/about">About</a><a href=\'/#top\'>Top</a>' +
      '<script src="/_next/static/chunks/a.js"></script><form action="https://app.example.com/api/forms/abc"></form>',
  );
  // In scripts the base path is configuration: it must become "" (Next.js treats "" as no base path)
  assert.equal(fillPlaceholders(js, opts), 'let d="";function f(a){return(0,d.pathHasPrefix)(a,"")}');
  assert.equal(fillPlaceholders(".hero{background:url(/__baba_base__/bg.svg)}", opts), ".hero{background:url(/bg.svg)}");
});

test("which files are rewritten, and the missing-base-path check", () => {
  for (const f of ["index.html", "about.txt", "_next/static/chunks/a.js", "x.css", "site.webmanifest"]) assert.ok(hasPlaceholders(f), f);
  for (const f of ["logo.png", "font.woff2", "Makefile"]) assert.ok(!hasPlaceholders(f), f);
  assert.ok(missingBasePath('<script src="/_next/static/chunks/a.js"></script>'));
  assert.ok(missingBasePath('<script src="/_expo/static/js/web/index.js" defer></script>'));
  assert.ok(!missingBasePath('<script src="/__baba_base__/_next/static/chunks/a.js"></script>'));
  assert.ok(!missingBasePath('<link href="style.css"><script src="script.js"></script>'), "plain HTML sites are fine");
});

import { isTextType } from "../../src/lib/sites/placeholders";
test("content types that are rewritten", () => {
  for (const t of ["text/html; charset=utf-8", "text/javascript; charset=utf-8", "text/plain; charset=utf-8", "application/json; charset=utf-8", "image/svg+xml", "application/manifest+json"]) assert.ok(isTextType(t), t);
  for (const t of ["image/png", "font/woff2", "application/pdf", "video/mp4"]) assert.ok(!isTextType(t), t);
});

test("the site's own address is filled in, without touching the base path", () => {
  const xml = "<loc>https://__baba_site__/menu</loc><loc>https://__baba_site__</loc>";
  assert.equal(
    fillPlaceholders(xml, { basePath: "/p/abc", formEndpoint: "", siteUrl: "https://d1.cloudfront.net/p/abc/" }),
    "<loc>https://d1.cloudfront.net/p/abc/menu</loc><loc>https://d1.cloudfront.net/p/abc</loc>",
  );
  assert.equal(fillPlaceholders(xml, { basePath: "", formEndpoint: "", siteUrl: "https://cafe.com" }), "<loc>https://cafe.com/menu</loc><loc>https://cafe.com</loc>");
});

test("Book buttons: __BABA_BOOKING_URL__ becomes the site's booking page on Baba's address", () => {
  const html = '<a href="__BABA_BOOKING_URL__">Book now</a><a href="__BABA_BOOKING_URL__?service=check-up">Book a check-up</a>';
  // Preview on Baba's own address (relative form endpoint)
  assert.equal(fillPlaceholders(html, { basePath: "/preview/abcdefghijklmnop", formEndpoint: "/api/forms/abcdefghijklmnop" }), '<a href="/book/abcdefghijklmnop">Book now</a><a href="/book/abcdefghijklmnop?service=check-up">Book a check-up</a>');
  // AWS preview, live site, Vercel and Cloudflare: the full address
  assert.equal(
    fillPlaceholders(html, { basePath: "", formEndpoint: "https://app.example.com/api/forms/abcdefghijklmnop" }),
    '<a href="https://app.example.com/book/abcdefghijklmnop">Book now</a><a href="https://app.example.com/book/abcdefghijklmnop?service=check-up">Book a check-up</a>',
  );
  // Inside Next.js page data the text lengths are recalculated too
  const raw = '<a href="__BABA_BOOKING_URL__">Book</a>';
  const flight = `1:T${Buffer.byteLength(raw).toString(16)},${raw}\n`;
  const filled = fillPlaceholders(flight, { basePath: "", formEndpoint: "https://app.example.com/api/forms/abcdefghijklmnop" });
  const text = '<a href="https://app.example.com/book/abcdefghijklmnop">Book</a>';
  assert.equal(filled, `1:T${Buffer.byteLength(text).toString(16)},${text}\n`);
});
