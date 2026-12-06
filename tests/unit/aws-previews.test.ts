import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { previewHtml } from "../../src/lib/sites/placeholders";

// The CloudFront function from infrastructure/terraform/sites.tf, run as plain JavaScript
const code = /code\s*=\s*<<-JS\n([\s\S]*?)\n\s*JS/.exec(readFileSync("infrastructure/terraform/sites.tf", "utf8"))![1];
const handler = new Function(`${code}\nreturn handler;`)() as (e: unknown) => { uri?: string; statusCode?: number };
const route = (host: string, uri: string) => {
  const r = handler({ request: { uri, headers: { host: { value: host } } } });
  return r.uri ?? r.statusCode;
};
const SLUG = "abcdef0123456789ab";
const CF = "d2s8pwglo2iccd.cloudfront.net";

test("previews on CloudFront's address map to p/<slug>/", () => {
  assert.equal(route(CF, `/p/${SLUG}`), `/p/${SLUG}/index.html`);
  assert.equal(route(CF, `/p/${SLUG}/`), `/p/${SLUG}/index.html`);
  assert.equal(route(CF, `/p/${SLUG}/about`), `/p/${SLUG}/about.html`);
  assert.equal(route(CF, `/p/${SLUG}/_next/static/chunks/a.js`), `/p/${SLUG}/_next/static/chunks/a.js`);
  assert.equal(route(CF, "/p/short/x"), 404);
  assert.equal(route(CF, "/"), 404);
});

test("live sites map their subdomain to <slug>/ and can't reach previews", () => {
  assert.equal(route(`${SLUG}.sites.example.com`, "/about"), `/${SLUG}/about.html`);
  assert.equal(route(`${SLUG}.sites.example.com`, `/p/${SLUG}/about`), `/${SLUG}/p/${SLUG}/about.html`);
  assert.equal(route("www.sites.example.com", "/"), 404);
});

test("preview pages get the base path, form endpoint, banner and <base>", () => {
  const html = previewHtml('<html><head><title>x</title></head><body><a href="/__baba_base__/about">A</a><form action="__BABA_FORM_ENDPOINT__"></form></body></html>', {
    basePath: `/p/${SLUG}`,
    formEndpoint: `https://app.example.com/api/forms/${SLUG}`,
  });
  assert.ok(html.includes(`<head><base href="/p/${SLUG}/">`));
  assert.ok(html.includes(`href="/p/${SLUG}/about"`));
  assert.ok(html.includes(`action="https://app.example.com/api/forms/${SLUG}"`));
  assert.ok(/Website preview made with Baba[\s\S]*<\/body>/.test(html));
});

// The preview "page not found" function (viewer response)
const tf = readFileSync("infrastructure/terraform/sites.tf", "utf8");
const notFoundCode = /"preview_not_found"[\s\S]*?code\s*=\s*<<-JS\n([\s\S]*?)\n\s*JS/.exec(tf)![1];
const notFound = new Function(`${notFoundCode}\nreturn handler;`)() as (e: unknown) => { statusCode: number; headers?: Record<string, { value: string }> };
const respond = (uri: string, statusCode: number) => {
  const r = notFound({ request: { uri }, response: { statusCode, headers: {} } });
  return r.statusCode === 302 ? r.headers!.location.value : r.statusCode;
};

test("a missing preview page goes to the site's 404 page, then to a plain message", () => {
  assert.equal(respond(`/p/${SLUG}/menu/biryanii.html`, 403), `/p/${SLUG}/404`);
  assert.equal(respond(`/p/${SLUG}/nope`, 404), `/p/${SLUG}/404`);
  assert.equal(respond(`/p/${SLUG}/404.html`, 403), "/p/gone"); // the site has no 404 page: no loop
  assert.equal(respond(`/p/${SLUG}/404`, 404), "/p/gone");
  assert.equal(respond(`/p/${SLUG}/menu.html`, 200), 200); // found pages are untouched
  assert.equal(respond(`/${SLUG}/about.html`, 403), 403); // live sites are untouched
});

test("/p/gone is a plain 'page not found' message made by CloudFront itself", () => {
  const r = handler({ request: { uri: "/p/gone", headers: { host: { value: CF } } } }) as { statusCode?: number; body?: { data: string } };
  assert.equal(r.statusCode, 404);
  assert.ok(r.body!.data.includes("This page isn't here"));
  assert.equal(route(`${SLUG}.sites.example.com`, "/p/gone"), `/${SLUG}/p/gone.html`); // only on the preview address
});
