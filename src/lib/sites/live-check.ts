import "server-only";
import type { Browser, HTTPRequest, HTTPResponse, Page } from "puppeteer-core";
import { chromiumPath, oneAtATime, publicHost } from "@/lib/site-import/render";
import { VISIT_PATH } from "./visits-core";
import { classifyForm, describeLiveCheck, isErrorScreen, isNoise, pagesToCheck, type FormReport, type FoundForm, type PageReport } from "./live-check-core";
import { SITE_CHECK_HEADER } from "./site-check-token";

/**
 * Opens a website's real link in a headless Chromium on Baba's server right after it's published,
 * like a visitor: every page on a laptop screen, the home page on a phone screen, and a click from
 * the home page to another page, and a test message through each form (see FormTest). It waits for late crashes (a page that shows, then turns into
 * "This page couldn't load") and reports script errors, browser errors and files that don't load.
 * See live-check-core.ts for what counts as broken and the report Baba gets.
 *
 * The page runs with no cookies and can only reach the site's own address and public hosts (never
 * private addresses), and it shares the one-browser-at-a-time queue with website import.
 */

const LIMITS = {
  /** The whole check, so publishing never waits long */
  totalMs: 100_000,
  pageMs: 20_000,
  /** Quiet network before reading the page */
  idleMs: 8_000,
  /** Extra time for late crashes: the one users saw came about a second after the page appeared */
  settleMs: 2_500,
  pages: 8,
  /** Forms a test message is sent through, per check */
  forms: 3,
};

/**
 * Where the site's forms post (Baba's form address for this site) and a signed header value that
 * marks the message as this check's test: the form service then deletes it and tells nobody.
 */
export type FormTest = { endpoint: string; token: () => string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0];
const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1 BabaSiteCheck/1.0";
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36 BabaSiteCheck/1.0";

/** The text a visitor sees in the server's HTML (before any script runs), roughly. */
const htmlText = (html: string) =>
  html
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<div role="note"[\s\S]*?<\/div>/i, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Checks a published site. siteUrl: the link visitors get (no trailing slash); files: the site's file
 * paths (to find its pages); before: something to wait for first (the AWS preview's cache refresh).
 */
export async function checkLiveSite(siteUrl: string, files: string[], before?: () => Promise<unknown>, forms?: FormTest) {
  const executablePath = chromiumPath();
  if (!executablePath) return describeLiveCheck(siteUrl, null, "no browser is installed on this server");
  const paths = pagesToCheck(files, LIMITS.pages);
  if (!paths.length) return describeLiveCheck(siteUrl, null, "the site has no pages to open");
  if (before) await before().catch(() => {});
  try {
    const reports = await oneAtATime(() => runChecks(executablePath, siteUrl.replace(/\/+$/, ""), paths, forms));
    const result = reports.length ? describeLiveCheck(siteUrl, reports) : describeLiveCheck(siteUrl, null, "it ran out of time");
    // On Admin → Errors too, so it's visible how often a published site breaks (Baba is told to fix it first)
    // The reasons it counts as broken (not the first lines of the report, which can be smaller problems)
    if (result.broken) console.warn(`[sites] a published website's link is broken for visitors (${siteUrl}):\n${result.reasons.slice(0, 4).join("\n")}`);
    return result;
  } catch (error) {
    console.warn("[sites] the check of a published link stopped:", message(error));
    return describeLiveCheck(siteUrl, null, `the browser stopped: ${message(error).slice(0, 120)}`);
  }
}

async function runChecks(executablePath: string, siteUrl: string, paths: string[], formTest?: FormTest) {
  const { default: puppeteer } = await import("puppeteer-core");
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    // Containers (AWS Fargate) can't give Chromium its own sandbox; the page is still limited below
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--no-first-run",
      "--no-zygote",
      "--disable-extensions",
      "--mute-audio",
      // No traffic of Chromium's own (updates, sync), only the site's
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
    ],
  });
  const deadline = Date.now() + LIMITS.totalMs;
  const stop = setTimeout(() => void browser.close().catch(() => {}), LIMITS.totalMs + 10_000);
  try {
    const jobs: { path: string; device: PageReport["device"] }[] = [...paths.map((path) => ({ path, device: "laptop" as const })), { path: "/", device: "phone" }];
    const reports: PageReport[] = [];
    const toSend: { report: PageReport; form: FoundForm & { index: number } }[] = [];
    const seen = new Set<string>();
    for (const job of jobs) {
      if (Date.now() > deadline - LIMITS.pageMs / 2) break;
      const { report, forms } = await checkPage(browser, siteUrl, job.path, job.device, job.device === "laptop" && job.path === "/" ? paths.slice(1) : null);
      reports.push(report);
      // Each form once (the same contact form is often on several pages)
      for (const form of forms) {
        if (seen.has(form.name)) continue;
        seen.add(form.name);
        const kind = classifyForm(form, { siteUrl, endpoint: formTest?.endpoint });
        if (kind === "send") toSend.push({ report, form });
        else if (kind) (report.forms ??= []).push(kind);
      }
    }
    // A test message through each form, like a visitor (after the pages, so their checks come first)
    for (const { report, form } of toSend.slice(0, LIMITS.forms)) {
      if (!formTest || Date.now() > deadline - LIMITS.pageMs) break;
      (report.forms ??= []).push(await sendForm(browser, siteUrl, report.path, form, formTest));
    }
    return reports;
  } finally {
    clearTimeout(stop);
    await browser.close().catch(() => {});
  }
}

async function checkPage(
  browser: Browser,
  siteUrl: string,
  path: string,
  device: PageReport["device"],
  clickTo: string[] | null,
): Promise<{ report: PageReport; forms: (FoundForm & { index: number })[] }> {
  const report: PageReport = { path, device, status: null, errorScreen: false, blank: false, scriptErrors: [], consoleErrors: [], failedRequests: [] };
  const page = await browser.newPage();
  const origin = new URL(siteUrl).origin;
  let afterClick = false;
  const clickErrors: string[] = [];
  let forms: (FoundForm & { index: number })[] = [];
  try {
    if (device === "phone") {
      await page.setUserAgent(MOBILE_UA);
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    } else {
      await page.setUserAgent(DESKTOP_UA);
      await page.setViewport({ width: 1366, height: 900 });
    }
    await limitRequests(page, origin);
    page.on("pageerror", (error) => (afterClick ? clickErrors : report.scriptErrors).push(message(error)));
    page.on("console", (entry) => {
      if (entry.type() === "error" && !isNoise(entry.text())) report.consoleErrors.push(entry.text().split("\n")[0]);
    });
    page.on("response", (response: HTTPResponse) => {
      if (response.status() < 400 || (response.request().isNavigationRequest() && response.frame() === page.mainFrame())) return;
      // Browsers ask for /favicon.ico at the top of the address on their own; a preview's icon is under its own path
      if (response.url() === `${origin}/favicon.ico` && !siteUrl.endsWith(origin)) return;
      report.failedRequests.push(`${response.status()} ${response.url()}`);
    });
    page.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText ?? "failed";
      // Requests we blocked ourselves, or the page cancelled (prefetches when moving on), aren't the site's fault
      if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/.test(reason)) return;
      report.failedRequests.push(`${reason} ${request.url()}`);
    });

    // The page itself, then a quiet network (a slow picture must not count as "didn't open")
    const response = await page.goto(path === "/" ? siteUrl : siteUrl + path, { waitUntil: "domcontentloaded", timeout: LIMITS.pageMs }).catch(() => null);
    report.status = response?.status() ?? null;
    const served = response ? htmlText(await response.text().catch(() => "")) : "";
    await page.waitForNetworkIdle({ idleTime: 500, timeout: LIMITS.idleMs }).catch(() => {});
    await sleep(LIMITS.settleMs);
    const shown = await visibleText(page);
    report.errorScreen = isErrorScreen(shown);
    report.blank = !report.errorScreen && served.length > 50 && shown.length < 20;
    if (device === "laptop" && !report.errorScreen) forms = await formsOn(page);

    // Move to another page by clicking its link (scripts load that page's data differently)
    const target = clickTo && !report.errorScreen ? await linkTo(page, siteUrl, clickTo) : null;
    if (target) {
      const before = page.url();
      afterClick = true;
      await page.evaluate((href) => {
        const link = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].find((a) => a.href === href && (!a.target || a.target === "_self"));
        link?.click();
      }, target.href);
      await page.waitForFunction((was: string) => location.href !== was, { timeout: 5_000 }, before).catch(() => {});
      await page.waitForNetworkIdle({ idleTime: 500, timeout: LIMITS.idleMs }).catch(() => {});
      await sleep(LIMITS.settleMs);
      report.navigation = { to: target.path, moved: page.url() !== before, errorScreen: isErrorScreen(await visibleText(page)), scriptErrors: clickErrors };
    }
  } finally {
    await page.close().catch(() => {});
  }
  return { report, forms };
}

/**
 * Only the site's own address, Baba's form address and public hosts (never private addresses), and
 * no video or live connections. extra: lets a request through with added headers (the test mark).
 */
async function limitRequests(page: Page, origin: string, extra?: { origin: string; headers: (request: HTTPRequest) => Record<string, string> | null }) {
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    void (async () => {
      try {
        const target = new URL(request.url());
        if (target.protocol === "data:" || target.protocol === "blob:") return await request.continue();
        // Baba's own checks aren't visitors: the visitor counter isn't loaded
        if (target.pathname.startsWith(VISIT_PATH)) return await request.abort("blockedbyclient");
        if (extra && target.origin === extra.origin) {
          const headers = extra.headers(request);
          return await request.continue(headers ? { headers: { ...request.headers(), ...headers } } : undefined);
        }
        const allowed =
          target.origin === origin ||
          ((target.protocol === "https:" || target.protocol === "http:") &&
            (!target.port || target.port === "80" || target.port === "443") &&
            !["media", "websocket", "eventsource"].includes(request.resourceType()) &&
            (await publicHost(target.hostname)));
        return allowed ? await request.continue() : await request.abort("blockedbyclient");
      } catch {
        await request.abort("blockedbyclient").catch(() => {});
      }
    })();
  });
}

/** The page's forms: their name (the hidden _form field), action as written and in full, and method. */
const formsOn = (page: Page) =>
  page
    .evaluate(() =>
      Array.from(document.forms).map((form, index) => {
        const raw = form.getAttribute("action") ?? "";
        let action = location.href;
        try {
          action = new URL(raw || location.href, location.href).href;
        } catch {
          // keep the page's own address
        }
        const named = form.querySelector<HTMLInputElement>('input[name="_form"]')?.value;
        return { index, raw, action, method: (form.getAttribute("method") || "get").toLowerCase(), name: (named || form.getAttribute("name") || form.id || `form ${index + 1}`).slice(0, 40) };
      }),
    )
    .catch(() => [] as (FoundForm & { index: number })[]);

/**
 * Sends one test message through a form on the real link: opens its page, fills every field like a
 * visitor (the hidden spam trap stays empty), presses its send button, and follows it to the page
 * shown afterwards. The request to Baba carries the signed test mark.
 */
async function sendForm(browser: Browser, siteUrl: string, path: string, form: FoundForm & { index: number }, test: FormTest): Promise<FormReport> {
  const page = await browser.newPage();
  const origin = new URL(siteUrl).origin;
  const endpoint = test.endpoint.replace(/\/+$/, "");
  const isEndpoint = (url: string) => url.split(/[?#]/)[0].replace(/\/+$/, "") === endpoint;
  let posted = false;
  const documents: { url: string; status: number }[] = [];
  try {
    await page.setUserAgent(DESKTOP_UA);
    await page.setViewport({ width: 1366, height: 900 });
    await limitRequests(page, origin, {
      origin: new URL(endpoint).origin,
      headers: (request) => {
        if (request.method() !== "POST" || !isEndpoint(request.url())) return null;
        posted = true;
        return { [SITE_CHECK_HEADER]: test.token() };
      },
    });
    // Some build tools wrap functions in __name(...): give the page a harmless one for fillForm
    await page.evaluateOnNewDocument("self.__name = self.__name || function (f) { return f; };");
    page.on("response", (response: HTTPResponse) => {
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) documents.push({ url: response.url(), status: response.status() });
    });
    await page.goto(path === "/" ? siteUrl : siteUrl + path, { waitUntil: "domcontentloaded", timeout: LIMITS.pageMs }).catch(() => null);
    await page.waitForNetworkIdle({ idleTime: 500, timeout: LIMITS.idleMs }).catch(() => {});

    const filled = await page.evaluate(fillForm, form.index).catch((e: unknown) => ({ ok: false, field: message(e).slice(0, 80) }));
    if (!filled.ok) return { name: form.name, outcome: "couldnt-fill", detail: filled.field };
    const before = documents.length;
    await page.evaluate((index) => {
      const target = document.forms[index];
      const button = target?.querySelector<HTMLElement>('button[type="submit"], button:not([type]), input[type="submit"]');
      if (button) button.click();
      else target?.requestSubmit();
    }, form.index);
    const until = Date.now() + 8_000;
    while (!posted && Date.now() < until) await sleep(100);
    if (!posted) return { name: form.name, outcome: "nothing-happened" };
    const settleUntil = Date.now() + LIMITS.pageMs;
    while (documents.length === before && Date.now() < settleUntil) await sleep(100);
    await page.waitForNetworkIdle({ idleTime: 500, timeout: LIMITS.idleMs }).catch(() => {});
    await sleep(LIMITS.settleMs);
    const after = documents[documents.length - 1];
    if (!after || documents.length === before) return { name: form.name, outcome: "rejected", detail: "nothing (no answer)" };
    if (isEndpoint(after.url)) return after.status >= 400 ? { name: form.name, outcome: "rejected", detail: String(after.status) } : { name: form.name, outcome: "sent" };
    if (after.status >= 400) return { name: form.name, outcome: "next-missing", detail: `${after.url.startsWith(siteUrl) ? after.url.slice(siteUrl.length).split("?")[0] || "/" : after.url} (${after.status})` };
    if (isErrorScreen(await visibleText(page))) return { name: form.name, outcome: "next-crashed" };
    return { name: form.name, outcome: "sent" };
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Runs in the page: fills the form's empty fields with plain test values (setting them the way typing
 * does, so scripts see them) and says which field still isn't valid, if any.
 */
function fillForm(index: number): { ok: boolean; field?: string } {
  const form = document.forms[index];
  if (!form) return { ok: false, field: "the form disappeared from the page" };
  const set = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const radios = new Set<string>();
  for (const el of Array.from(form.elements)) {
    if (el instanceof HTMLInputElement) {
      const type = el.type;
      if (["hidden", "submit", "button", "reset", "image", "file", "color"].includes(type) || el.disabled || el.readOnly) continue;
      // The spam trap: a real visitor never sees or fills it
      if (el.name === "_gotcha" || (el.tabIndex === -1 && el.getAttribute("aria-hidden") === "true")) continue;
      if (type === "checkbox") {
        if (el.required && !el.checked) el.click();
        continue;
      }
      if (type === "radio") {
        if (!radios.has(el.name)) {
          radios.add(el.name);
          const group = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter((r) => r.name === el.name);
          if (!group.some((r) => r.checked)) el.click();
        }
        continue;
      }
      if (el.value) continue;
      const hint = `${el.name} ${el.id} ${el.autocomplete} ${el.placeholder}`.toLowerCase();
      let value = "Baba site check";
      if (type === "email" || /e-?mail/.test(hint)) value = "site-check@example.com";
      else if (type === "tel" || /phone|mobile|tel/.test(hint)) value = "07700 900000";
      else if (type === "number" || type === "range") value = el.min && Number(el.min) > 1 ? el.min : el.max && Number(el.max) < 1 ? el.max : "1";
      else if (type === "date") value = el.min && el.min > day ? el.min : el.max && el.max < day ? el.max : day;
      else if (type === "time") value = el.min || "12:00";
      else if (type === "datetime-local") value = `${day}T12:00`;
      else if (type === "month") value = day.slice(0, 7);
      else if (type === "week") continue;
      else if (type === "url" || /website|url/.test(hint)) value = "https://example.com";
      else if (/post ?code|postal|zip/.test(hint)) value = "SW1A 1AA";
      else if (/name/.test(hint)) value = "Baba Site Check";
      if (el.minLength > value.length) value = value.padEnd(el.minLength, " test").slice(0, Math.max(el.minLength, value.length));
      if (el.maxLength > 0) value = value.slice(0, el.maxLength);
      set(el, value);
    } else if (el instanceof HTMLTextAreaElement) {
      if (!el.value && !el.disabled && !el.readOnly) set(el, "This is an automatic test from Baba to check this form works. Please ignore it.".slice(0, el.maxLength > 0 ? el.maxLength : undefined));
    } else if (el instanceof HTMLSelectElement) {
      if (!el.value && !el.disabled) {
        const option = Array.from(el.options).find((o) => o.value && !o.disabled);
        if (option) set(el, option.value);
      }
    }
  }
  const invalid = Array.from(form.elements).find(
    (el) => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) && el.willValidate && !el.checkValidity(),
  ) as HTMLInputElement | undefined;
  return invalid ? { ok: false, field: `the field "${invalid.name || invalid.id || invalid.type}"` } : { ok: true };
}

/** The page's text without Baba's preview note. */
const visibleText = (page: import("puppeteer-core").Page) =>
  page
    .evaluate(() => {
      const body = document.body;
      if (!body) return "";
      const note = body.querySelector('[role="note"]')?.textContent ?? "";
      return (body.innerText || "").replace(note, "").trim();
    })
    .catch(() => "");

/** A link on the page to one of the site's other pages (the first in the order checked). */
async function linkTo(page: import("puppeteer-core").Page, siteUrl: string, paths: string[]) {
  // Links that open in the same tab (a new tab or a download leaves this page where it is anyway)
  const hrefs = await page
    .$$eval("a[href]", (links) =>
      (links as HTMLAnchorElement[]).filter((a) => (!a.target || a.target === "_self") && !a.hasAttribute("download")).map((a) => a.href),
    )
    .catch(() => [] as string[]);
  const clean = (href: string) => href.replace(/[?#].*$/, "").replace(/\/+$/, "");
  for (const path of paths) {
    const want = clean(siteUrl + path);
    const href = hrefs.find((h) => clean(h) === want);
    if (href) return { href, path };
  }
  return null;
}
