import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assetPathFor,
  finalizeText,
  formBlockReason,
  pagePathFor,
  relativePath,
  rewriteCss,
  wantsExactCopy,
} from "../../src/lib/site-import/replica-core";

test("each page gets a file that works without a server's help", () => {
  assert.equal(pagePathFor("https://shop.example.com/"), "index.html");
  assert.equal(pagePathFor("https://shop.example.com"), "index.html");
  assert.equal(pagePathFor("https://shop.example.com/about"), "about/index.html");
  assert.equal(pagePathFor("https://shop.example.com/about/"), "about/index.html");
  assert.equal(pagePathFor("https://shop.example.com/menu/drinks.html"), "menu/drinks.html");
  assert.equal(pagePathFor("https://shop.example.com/Contact%20Us/"), "contact-us/index.html");
  // A page with a query is its own page, not the same as the one without
  const a = pagePathFor("https://shop.example.com/products?page=2");
  const b = pagePathFor("https://shop.example.com/products?page=3");
  assert.match(a, /^products-[a-z0-9]+\/index\.html$/);
  assert.notEqual(a, b);
  // No way out of the site folder
  assert.equal(pagePathFor("https://shop.example.com/../../etc/passwd"), "etc/passwd/index.html");
});

test("relative links between pages and files", () => {
  assert.equal(relativePath("index.html", "assets/a.css"), "assets/a.css");
  assert.equal(relativePath("about/index.html", "assets/a.css"), "../assets/a.css");
  assert.equal(relativePath("a/b/index.html", "index.html"), "../../index.html");
  assert.equal(relativePath("assets/site.css", "assets/font.woff2"), "font.woff2");
  assert.equal(relativePath("about/index.html", "about/index.html"), "index.html");
});

test("files keep a readable name and the right ending", () => {
  const used = new Set<string>();
  const logo = assetPathFor("https://cdn.example.com/img/Logo%20Main.PNG?v=3", "image/png", used);
  assert.match(logo, /^assets\/logo-main-[a-z0-9]{6,}\.png$/);
  // The same name twice (different address) can't overwrite the first
  const other = assetPathFor("https://cdn2.example.com/img/Logo%20Main.PNG", "image/png", used);
  assert.notEqual(other, logo);
  // The ending comes from the file's type when the address has none
  assert.match(assetPathFor("https://fonts.example.com/s/abc", "font/woff2", used), /\.woff2$/);
  assert.match(assetPathFor("https://example.com/style", "text/css; charset=utf-8", used), /\.css$/);
});

test("styles: every url() and @import becomes a placeholder for the copied file", () => {
  const seen: [string, string][] = [];
  const register = (url: string, kind: "css" | "file") => {
    seen.push([url, kind]);
    return `baba-asset:${seen.length - 1}`;
  };
  const css = [
    `@import url("/css/base.css");`,
    `@import 'theme.css' screen;`,
    `body{background:url(../img/bg.jpg) no-repeat}`,
    `@font-face{font-family:X;src:url('https://fonts.example.com/x.woff2') format("woff2")}`,
    `.icon{background:url("data:image/svg+xml;utf8,<svg/>")}`,
    `.svg{fill:url(#grad)}`,
  ].join("\n");
  const out = rewriteCss(css, "https://example.com/static/css/site.css", register);
  assert.deepEqual(seen, [
    ["https://example.com/css/base.css", "css"],
    ["https://example.com/static/css/theme.css", "css"],
    ["https://example.com/static/img/bg.jpg", "file"],
    ["https://fonts.example.com/x.woff2", "file"],
  ]);
  assert.match(out, /@import url\("baba-asset:0"\);/);
  assert.match(out, /@import url\("baba-asset:1"\) screen;/);
  assert.match(out, /url\("baba-asset:2"\) no-repeat/);
  assert.match(out, /url\("baba-asset:3"\) format\("woff2"\)/);
  assert.ok(out.includes(`url("data:image/svg+xml;utf8,<svg/>")`), "inline pictures stay as they are");
  assert.ok(out.includes("url(#grad)"), "references inside the page stay as they are");
});

test("placeholders become relative links; anything not copied keeps its real address", () => {
  const targets = {
    asset: (i: number) => (i === 0 ? "assets/a.css" : null),
    assetUrl: (i: number) => ["https://x.com/a.css", "https://x.com/big.mp4"][i] ?? null,
    page: (i: number) => (i === 0 ? "about/index.html" : null),
    pageUrl: (i: number) => ["https://x.com/about", "https://x.com/blog"][i] ?? null,
  };
  const html = `<link href="baba-asset:0"><video src="baba-asset:1"></video><a href="baba-page:0#team">A</a><a href="baba-page:1">B</a>`;
  assert.equal(
    finalizeText(html, "contact/index.html", targets),
    `<link href="../assets/a.css"><video src="https://x.com/big.mp4"></video><a href="../about/index.html#team">A</a><a href="https://x.com/blog">B</a>`,
  );
  // A placeholder with no record at all is dropped, never left in the page
  assert.equal(finalizeText(`<img src="baba-asset:9">`, "index.html", targets), `<img src="">`);
});

test("sign-in and payment forms are recognised so they can't collect real details", () => {
  assert.equal(formBlockReason([{ type: "email", name: "email" }, { type: "password", name: "pw" }]), "sign-in");
  assert.equal(formBlockReason([{ type: "text", name: "cardnumber", autocomplete: "cc-number" }]), "payment");
  assert.equal(formBlockReason([{ type: "text", name: "card_cvc" }]), "payment");
  assert.equal(formBlockReason([{ type: "text", name: "iban" }]), "payment");
  assert.equal(formBlockReason([{ type: "tel", name: "otp", autocomplete: "one-time-code" }]), "sign-in");
  assert.equal(formBlockReason([{ type: "text", name: "name" }, { type: "email", name: "email" }, { type: "textarea", name: "message" }]), null);
  assert.equal(formBlockReason([{ type: "search", name: "q" }]), null);
});

test("knows when someone asks for an exact copy", () => {
  for (const ask of [
    "copy this exact same website https://example.com",
    "Make a replica of example.com",
    "clone this site: https://example.com",
    "check this website completely and create a same as it is replica",
    "build me a 100% identical copy of https://shop.example.com",
    "mirror this website",
  ]) {
    assert.equal(wantsExactCopy(ask), true, ask);
  }
  for (const ask of ["redesign my website example.com", "audit https://example.com for SEO", "make it look like this", "copy the text from our about page"]) {
    assert.equal(wantsExactCopy(ask), false, ask);
  }
});
