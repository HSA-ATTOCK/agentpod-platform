import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { classifyForm, describeLiveCheck, isErrorScreen, isNoise, pagesToCheck, previewReply, type FormReport, type PageReport } from "../../src/lib/sites/live-check-core";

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

test("checks the home page first, then the other pages, never the not-found pages or build files", () => {
  const files = [
    "_next/static/chunks/main.js",
    "contact.html",
    "index.html",
    "404.html",
    "_not-found.html",
    "_not-found/index.html",
    "about.html",
    "menu/index.html",
    "+not-found.html",
    "index.txt",
    "logo.svg",
    "blog/first-post.html",
  ];
  assert.deepEqual(pagesToCheck(files), ["/", "/about", "/contact", "/menu/", "/blog/first-post"]);
  assert.equal(pagesToCheck(files, 3).length, 3);
  assert.equal(pagesToCheck(files, 3)[0], "/");
});

test("recognises Next.js's error screen in its old and new wording", () => {
  assert.equal(isErrorScreen("This page couldn’t load\nReload to try again, or go back."), true);
  assert.equal(isErrorScreen("This page couldn't load"), true);
  assert.equal(isErrorScreen("Application error: a client-side exception has occurred (see the browser console for more information)."), true);
  assert.equal(isErrorScreen("Welcome to Bean & Brew. Our page couldn't be nicer."), false);
});

test("leaves out browser messages that only repeat a failed file", () => {
  assert.equal(isNoise("Failed to load resource: the server responded with a status of 404 (Not Found)"), true);
  assert.equal(isNoise("Refused to execute inline script because it violates the following Content Security Policy directive"), false);
  assert.equal(isNoise("Uncaught Error: Minified React error #412"), false);
});

test("a site that works: says what was checked", () => {
  const result = describeLiveCheck(URL, [ok("/"), ok("/about"), ok("/", "phone")]);
  assert.equal(result.ok, true);
  assert.equal(result.broken, false);
  assert.match(result.text, /2 pages/);
  assert.match(result.text, /laptop and phone/);
  assert.match(result.text, /no errors/i);
});

test("a page that turns into the error screen is broken: don't share the link, fix it first", () => {
  const crashed: PageReport = { ...ok("/"), errorScreen: true, scriptErrors: ["EvalError: Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source"] };
  const result = describeLiveCheck(URL, [crashed, ok("/about")]);
  assert.equal(result.ok, false);
  assert.equal(result.broken, true);
  assert.match(result.text, /NOT WORKING/);
  assert.match(result.text, /don't give this link to the user/i);
  assert.match(result.text, /This page couldn't load/);
  assert.match(result.text, /unsafe-eval/);
  assert.match(result.text, /Website Builder/);
  assert.match(result.text, /publish again with the same site_id/);
  // The rules the preview enforces, so the fix is the right one
  assert.match(result.text, /eval/);
  assert.match(result.text, /fetch\(\)/);
});

test("every kind of blocking problem counts as broken", () => {
  const cases: PageReport[] = [
    { ...ok("/"), status: 404 },
    { ...ok("/"), status: null },
    { ...ok("/"), blank: true },
    { ...ok("/"), scriptErrors: ["TypeError: Cannot read properties of undefined (reading 'map')"] },
    { ...ok("/"), failedRequests: ["404 https://d123.cloudfront.net/p/abcdef0123456789ab/_next/static/chunks/app.js"] },
    { ...ok("/"), failedRequests: ["404 https://d123.cloudfront.net/p/abcdef0123456789ab/_next/static/css/site.css"] },
    { ...ok("/"), navigation: { to: "/about", moved: true, errorScreen: true, scriptErrors: [] } },
    { ...ok("/"), navigation: { to: "/about", moved: false, errorScreen: false, scriptErrors: [] } },
    { ...ok("/"), navigation: { to: "/about", moved: true, errorScreen: false, scriptErrors: ["TypeError: x is undefined"] } },
  ];
  for (const report of cases) assert.equal(describeLiveCheck(URL, [report]).broken, true, JSON.stringify(report));
});

test("smaller problems are listed to fix, without calling the site broken", () => {
  const result = describeLiveCheck(URL, [
    { ...ok("/"), consoleErrors: ["Refused to connect to 'https://api.example.com/menu' because it violates the following Content Security Policy directive: \"connect-src 'self'\""] },
    { ...ok("/about"), failedRequests: ["404 https://d123.cloudfront.net/p/abcdef0123456789ab/about/__next._tree.txt"] },
    // An outside script that failed is worth fixing, but the site's own scripts still ran
    { ...ok("/contact"), failedRequests: ["blocked https://widgets.example.com/chat.js"] },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.broken, false);
  assert.match(result.text, /api\.example\.com/);
  assert.match(result.text, /__next\._tree\.txt/);
  assert.match(result.text, /widgets\.example\.com\/chat\.js/);
  assert.doesNotMatch(result.text, /NOT WORKING/);
});

test("a problem after clicking a link names the page it went to", () => {
  const result = describeLiveCheck(URL, [{ ...ok("/"), navigation: { to: "/menu", moved: true, errorScreen: false, scriptErrors: ["Error: Connection closed."] } }]);
  assert.match(result.text, /clicking the link to \/menu/);
  assert.match(result.text, /Connection closed/);
});

test("a link that does nothing when clicked is broken (the page data for the next page didn't load)", () => {
  const result = describeLiveCheck(URL, [{ ...ok("/"), navigation: { to: "/about", moved: false, errorScreen: false, scriptErrors: [] } }]);
  assert.equal(result.broken, true);
  assert.match(result.text, /clicking the link to \/about did nothing/);
});

test("only says it clicked between pages when it did", () => {
  assert.doesNotMatch(describeLiveCheck(URL, [ok("/")]).text, /clicked/);
  assert.match(describeLiveCheck(URL, [{ ...ok("/"), navigation: { to: "/about", moved: true, errorScreen: false, scriptErrors: [] } }]).text, /clicked a link/);
});

test("long lists are cut short so the reply stays readable", () => {
  const many: PageReport = { ...ok("/"), consoleErrors: Array.from({ length: 30 }, (_, i) => `error number ${i} ${"x".repeat(400)}`) };
  const result = describeLiveCheck(URL, [many]);
  assert.ok(result.text.length < 4000, String(result.text.length));
  assert.match(result.text, /more/);
});

test("when the check couldn't run, it says so and doesn't block the link", () => {
  const result = describeLiveCheck(URL, null, "no browser is installed on this server");
  assert.equal(result.ok, true);
  assert.equal(result.broken, false);
  assert.match(result.text, /couldn't check the real link/i);
  assert.match(result.text, /no browser is installed/);
  // Not saved as a passing check
  assert.equal(result.checked, false);
  assert.equal(describeLiveCheck(URL, [ok("/")]).checked, true);
});

test("a broken site doesn't send Baba round in circles: one rebuild, then tell the user", () => {
  const result = describeLiveCheck(URL, [{ ...ok("/"), errorScreen: true }]);
  assert.match(result.text, /still there after one rebuild/);
  assert.match(result.text, /tell the user/);
});

const published = { name: "bean-brew", version: 3, fileCount: 42, url: URL, siteId: "11111111-2222-3333-4444-555555555555" };

test("the publish reply: a working site is shared with the check's result", () => {
  const reply = previewReply(published, describeLiveCheck(URL, [ok("/")]));
  assert.equal(reply.isError, false);
  assert.match(reply.text, /Published "bean-brew" version 3 \(42 files\)/);
  assert.match(reply.text, new RegExp(`Preview link: ${URL}`));
  assert.match(reply.text, /site_id: 11111111/);
  assert.match(reply.text, /no errors/);
  assert.match(reply.text, /Share this link with the user/);
});

test("the publish reply: a broken site is an error and isn't shared", () => {
  const reply = previewReply(published, describeLiveCheck(URL, [{ ...ok("/"), errorScreen: true }]));
  assert.equal(reply.isError, true);
  assert.match(reply.text, /NOT WORKING/);
  assert.doesNotMatch(reply.text, /Share this link with the user/);
  // Still says where it is and how to update the same link
  assert.match(reply.text, /site_id: 11111111/);
  assert.match(reply.text, /publish again with this site_id/);
});

test("publishing and restoring through Baba check the real link", () => {
  const root = join(__dirname, "..", "..");
  const sites = readFileSync(join(root, "src", "lib", "sites", "sites.ts"), "utf8");
  const tools = readFileSync(join(root, "src", "lib", "workspace-tools", "tools.ts"), "utf8");
  // After the site's status is updated, so a preview served by Baba itself can be opened
  const publish = sites.slice(sites.indexOf("export async function publishSitePreview"), sites.indexOf("export async function storeSiteVersion"));
  const store = sites.slice(sites.indexOf("export async function storeSiteVersion"), sites.indexOf("export async function restoreSiteVersion"));
  assert.match(store, /status: "preview"/, "storing a version switches the site to it");
  assert.ok(publish.indexOf("checkLiveSite(") > publish.indexOf("await storeSiteVersion("), "check runs after the site is switched to the new version");
  assert.match(tools, /previewReply\(/);
  const restore = tools.slice(tools.indexOf('case "site_restore_version"'), tools.indexOf('case "db_query"'));
  assert.match(restore, /checkRestoredSite\(/);
  assert.match(restore, /isError: Boolean\(check\?\.broken\)/);
  const restoreCheck = sites.slice(sites.indexOf("export async function checkRestoredSite"));
  assert.match(restoreCheck, /const url = previewUrl\(restored\.slug\);\n  const check = await checkLiveSite\(url,/);
});

test("forms: a test message that arrived is mentioned, and the site works", () => {
  const result = describeLiveCheck(URL, [{ ...ok("/contact"), forms: [{ name: "contact", outcome: "sent" }] }]);
  assert.equal(result.ok, true);
  assert.match(result.text, /sent a test message through 1 form/);
  assert.match(result.text, /nobody was notified/);
});

test("forms that lose visitors' messages count as broken, each with its reason", () => {
  const cases: [FormReport, RegExp][] = [
    [{ name: "contact", outcome: "not-connected", detail: "__BABA_FORM_ENDPOINT__" }, /isn't connected to Baba/],
    [{ name: "contact", outcome: "outside", detail: "https://formspree.io/f/x" }, /formspree\.io/],
    [{ name: "booking", outcome: "nothing-happened" }, /did nothing/],
    [{ name: "order", outcome: "rejected", detail: "500" }, /answered 500/],
    [{ name: "contact", outcome: "next-missing", detail: "/thank-you (404)" }, /doesn't exist \(\/thank-you \(404\)\)/],
    [{ name: "contact", outcome: "next-crashed" }, /thank-you page turned into the error screen/],
  ];
  for (const [form, text] of cases) {
    const result = describeLiveCheck(URL, [{ ...ok("/contact"), forms: [form] }]);
    assert.equal(result.broken, true, form.outcome);
    assert.match(result.text, text, form.outcome);
    assert.match(result.text, new RegExp(`"${form.name}" form`), form.outcome);
  }
});

test("a form Baba couldn't fill in is listed to check by hand, without calling the site broken", () => {
  const result = describeLiveCheck(URL, [{ ...ok("/contact"), forms: [{ name: "quote", outcome: "couldnt-fill", detail: "the field \"postcode\"" }] }]);
  assert.equal(result.broken, false);
  assert.equal(result.ok, false);
  assert.match(result.text, /couldn't fill in the "quote" form/);
  assert.match(result.text, /postcode/);
});

test("which forms get a test message, and which are reported without sending", () => {
  const endpoint = "https://app.baba.test/api/forms/abcdef0123456789ab";
  const site = { siteUrl: URL, endpoint };
  const form = (raw: string, method = "post", action?: string) => ({ name: "contact", raw, method, action: action ?? raw });
  assert.equal(classifyForm(form(endpoint), site), "send");
  assert.equal(classifyForm(form(`${endpoint}?x=1`), site), "send");
  assert.deepEqual(classifyForm(form("__BABA_FORM_ENDPOINT__", "post", `${URL}/__BABA_FORM_ENDPOINT__`), site), { name: "contact", outcome: "not-connected", detail: "__BABA_FORM_ENDPOINT__" });
  assert.equal((classifyForm(form("https://app.baba.test/api/forms/zzzzzz0123456789zz"), site) as FormReport).outcome, "not-connected");
  assert.equal((classifyForm(form(endpoint, "get"), site) as FormReport).outcome, "not-connected");
  assert.deepEqual(classifyForm(form("https://formspree.io/f/abc"), site), { name: "contact", outcome: "outside", detail: "formspree.io" });
  // The site's own search (GET to itself), a form with no action, and mail links aren't messages to Baba
  assert.equal(classifyForm(form("/search", "get", `${URL}/search`), site), null);
  assert.equal(classifyForm(form("", "get", `${URL}/contact`), site), null);
  assert.equal(classifyForm(form("mailto:hello@example.com"), site), null);
  // Without Baba's address (no test possible), the placeholder is still caught
  assert.equal((classifyForm(form("__BABA_FORM_ENDPOINT__"), { siteUrl: URL }) as FormReport).outcome, "not-connected");
  assert.equal(classifyForm(form(endpoint), { siteUrl: URL }), null);
});
