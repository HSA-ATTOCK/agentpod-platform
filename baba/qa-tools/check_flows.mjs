// Interaction check: node check_flows.mjs <base-url> flows.json   (failure screenshots in ./qa-shots/)
// flows.json: [{ "name": "add to cart", "device": "phone", "steps": [ { "go": "/menu" }, { "clickText": "Add to cart" }, ... ] }]
// Steps: go (+ "status": 404 for an address that must show the not-found page), click (CSS), clickText (visible text), fill + value, select + value, check (CSS), press (key), reload, wait (ms),
// expectText / expectNoText (visible text), expect (CSS) + text, expectCount (CSS) + count, expectUrl (part of the address),
// expectForm ({ field: "part of the value" }: the last form sent), screenshot (name).
// Each flow starts in a fresh browser (empty cart and storage). Forms aren't really sent: they're caught and checked,
// then the browser goes to the form's _next page with ?ref=QA7REF, like Baba does (check the page shows QA7REF).
// "Book" links to __BABA_BOOKING_URL__ (Baba's online booking page, filled in on publish) open a stand-in page
// showing "Online booking"; the booking itself is on Baba's address and isn't part of this check.
import { mkdirSync, readFileSync } from "node:fs";
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";

const [base, file] = process.argv.slice(2);
if (!base || !file) throw new Error("Usage: node check_flows.mjs <base-url> flows.json");
const root = base.replace(/\/$/, "");
const flows = JSON.parse(readFileSync(file, "utf8"));
mkdirSync("qa-shots", { recursive: true });
const browser = await puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: true });
const TIMEOUT = 5000;
let failed = 0;

// Finds a visible clickable element by its text (buttons, links, labels, tabs, menu items...)
async function byText(page, text, nth = 0) {
  const handle = await page.waitForFunction(
    (t, n) => {
      const want = t.toLowerCase();
      const visible = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden";
      const all = [...document.querySelectorAll('button, a, [role="button"], [role="tab"], [role="menuitem"], [role="option"], label, summary, input[type="submit"], input[type="button"]')];
      const hits = all.filter((e) => visible(e) && ((e.innerText || e.value || e.getAttribute("aria-label") || "").trim().toLowerCase().includes(want)));
      return hits[n] ?? null;
    },
    { timeout: TIMEOUT },
    text,
    nth,
  );
  return handle.asElement();
}

const visibleText = (page) => page.evaluate(() => document.body.innerText.replace(/Website preview made with Baba.*/s, ""));

for (const flow of flows) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(flow.device === "phone" ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1440, height: 900 });
  const errors = [];
  const sent = [];
  let missing = null; // the address a go step expects to be not found
  page.on("pageerror", (e) => errors.push(`script error: ${e.message}`));
  // Errors a page catches and logs (a crash React catches shows the error screen and only logs it), blocked requests
  page.on("console", (m) => m.type() === "error" && !/^Failed to load resource/.test(m.text()) && errors.push(`browser error: ${m.text().split("\n")[0]}`));
  page.on("response", (r) => r.status() >= 400 && !r.url().includes("__BABA_FORM_ENDPOINT__") && r.url() !== missing && errors.push(`${r.status()} ${r.url()}`));
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    if (req.url().includes("__BABA_BOOKING_URL__") && req.isNavigationRequest()) {
      return req.respond({ status: 200, contentType: "text/html", body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>Online booking</title></head><body><h1>Online booking</h1><p>Baba\'s booking page opens here on the published website.</p></body></html>' });
    }
    if (!req.url().includes("__BABA_FORM_ENDPOINT__")) return req.continue();
    // A form being sent to Baba: keep what it sent, then act like Baba (go to the form's _next page, if any)
    const body = req.postData() ?? "";
    let fields = {};
    const type = req.headers()["content-type"] ?? "";
    try {
      if (type.includes("json")) fields = JSON.parse(body);
      else if (type.includes("multipart/form-data")) {
        // FormData sent with fetch(): one part per field
        const boundary = type.split("boundary=")[1]?.replace(/"/g, "");
        for (const part of boundary ? body.split(`--${boundary}`) : []) {
          const m = part.match(/name="([^"]+)"(?:; filename="[^"]*")?\r?\n(?:[^\r\n]+\r?\n)*\r?\n([\s\S]*?)\r?\n?$/);
          if (m) fields[m[1]] = m[2];
        }
      } else fields = Object.fromEntries(new URLSearchParams(body));
    } catch {
      fields = { raw: body };
    }
    sent.push(fields);
    const next = typeof fields._next === "string" ? fields._next.replace(/^\.?\//, "") : "";
    if (next && req.isNavigationRequest()) return req.respond({ status: 303, headers: { Location: `${root}/${next}?ref=QA7REF` }, body: "" });
    return req.respond({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: '{"ok":true}' });
  });

  const log = [];
  let ok = true;
  for (const [i, step] of (flow.steps ?? []).entries()) {
    const label = JSON.stringify(step);
    try {
      if (step.go !== undefined) {
        const url = root + (step.go === "/" ? "" : step.go);
        missing = step.status === 404 ? url : null;
        const res = await page.goto(url, { waitUntil: "networkidle0" });
        if (step.status !== undefined && res?.status() !== step.status) throw new Error(`the address answered ${res?.status()}, expected ${step.status}`);
      } else if (step.click) await (await page.waitForSelector(step.click, { visible: true, timeout: TIMEOUT })).click();
      else if (step.clickText) await (await byText(page, step.clickText, step.nth ?? 0)).click();
      else if (step.fill) {
        const el = await page.waitForSelector(step.fill, { visible: true, timeout: TIMEOUT });
        await el.click({ count: 3 });
        await el.type(String(step.value ?? ""));
      } else if (step.select) await page.select(step.select, String(step.value));
      else if (step.check) await (await page.waitForSelector(step.check, { timeout: TIMEOUT })).click();
      else if (step.press) await page.keyboard.press(step.press);
      else if (step.reload) await page.reload({ waitUntil: "networkidle0" });
      else if (step.wait) await new Promise((r) => setTimeout(r, Math.min(step.wait, 10000)));
      else if (step.expectText) await page.waitForFunction((t) => document.body.innerText.toLowerCase().includes(t.toLowerCase()), { timeout: TIMEOUT }, step.expectText);
      else if (step.expectNoText) {
        await new Promise((r) => setTimeout(r, 300));
        if ((await visibleText(page)).toLowerCase().includes(step.expectNoText.toLowerCase())) throw new Error(`"${step.expectNoText}" is still visible`);
      } else if (step.expect) {
        await page.waitForFunction(
          (sel, t) => { const e = document.querySelector(sel); return e && (t === undefined || e.innerText.trim().toLowerCase().includes(String(t).toLowerCase())); },
          { timeout: TIMEOUT }, step.expect, step.text,
        ).catch(async () => {
          const now = await page.$eval(step.expect, (e) => e.innerText.trim()).catch(() => "(not found)");
          throw new Error(`${step.expect} shows "${now.slice(0, 80)}"${step.text !== undefined ? `, expected "${step.text}"` : ""}`);
        });
      } else if (step.expectCount) {
        await page.waitForFunction(
          (sel, n) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).length === n,
          { timeout: TIMEOUT }, step.expectCount, step.count,
        ).catch(async () => {
          const n = await page.$$eval(step.expectCount, (els) => els.filter((e) => e.getClientRects().length).length);
          throw new Error(`${n} visible ${step.expectCount}, expected ${step.count}`);
        });
      } else if (step.expectUrl) await page.waitForFunction((u) => location.href.includes(u), { timeout: TIMEOUT }, step.expectUrl);
      else if (step.expectForm) {
        await page.waitForFunction(() => true, { timeout: 10 });
        const deadline = Date.now() + TIMEOUT;
        while (!sent.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
        const last = sent.at(-1);
        if (!last) throw new Error("no form was sent");
        for (const [k, v] of Object.entries(step.expectForm)) {
          if (!String(last[k] ?? "").toLowerCase().includes(String(v).toLowerCase())) throw new Error(`form field "${k}" was "${String(last[k] ?? "(missing)").slice(0, 80)}", expected it to include "${v}"`);
        }
        log.push(`    form sent: ${JSON.stringify(last).slice(0, 300)}`);
      } else if (step.screenshot) await page.screenshot({ path: `qa-shots/flow-${step.screenshot}.png` });
      else throw new Error("unknown step");
      log.push(`  ok   ${i + 1}. ${label}`);
    } catch (error) {
      ok = false;
      const shot = `qa-shots/flow-${flow.name.replace(/[^\w-]+/g, "-")}-failed.png`;
      await page.screenshot({ path: shot }).catch(() => {});
      log.push(`  FAIL ${i + 1}. ${label}\n       ${String(error.message ?? error).split("\n")[0]}\n       screenshot: ${shot}`);
      break;
    }
  }
  // A page can show, then crash a second later into Next.js's "This page couldn't load" screen
  await new Promise((r) => setTimeout(r, 1500));
  if (await page.evaluate(() => /This page couldn[’']t load|Application error: a (client|server)-side exception/i.test(document.body?.innerText ?? "")).catch(() => false)) {
    errors.unshift(`the page turned into the error screen "This page couldn't load": a script crashed (the errors below say why); visitors see a black error page`);
  }
  if (errors.length) {
    ok = false;
    log.push(...[...new Set(errors)].map((e) => `  ERROR ${e}`));
  }
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${flow.name} (${flow.device ?? "desktop"})\n${log.join("\n")}`);
  await context.close();
}
await browser.close();
console.log(failed ? `${failed} of ${flows.length} flow(s) failed` : `All ${flows.length} flow(s) passed`);
