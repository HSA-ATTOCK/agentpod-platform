import "server-only";
import type { Browser, HTTPResponse } from "puppeteer-core";
import { chromiumPath, oneAtATime, publicHost } from "@/lib/site-import/render";
import { describeLiveCheck, isErrorScreen, isNoise, pagesToCheck, type PageReport } from "./live-check-core";

/**
 * Opens a website's real link in a headless Chromium on Baba's server right after it's published,
 * like a visitor: every page on a laptop screen, the home page on a phone screen, and a click from
 * the home page to another page. It waits for late crashes (a page that shows, then turns into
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
};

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
export async function checkLiveSite(siteUrl: string, files: string[], before?: () => Promise<unknown>) {
  const executablePath = chromiumPath();
  if (!executablePath) return describeLiveCheck(siteUrl, null, "no browser is installed on this server");
  const paths = pagesToCheck(files, LIMITS.pages);
  if (!paths.length) return describeLiveCheck(siteUrl, null, "the site has no pages to open");
  if (before) await before().catch(() => {});
  try {
    const reports = await oneAtATime(() => runChecks(executablePath, siteUrl.replace(/\/+$/, ""), paths));
    const result = reports.length ? describeLiveCheck(siteUrl, reports) : describeLiveCheck(siteUrl, null, "it ran out of time");
    // On Admin → Errors too, so it's visible how often a published site breaks (Baba is told to fix it first)
    if (result.broken) console.warn(`[sites] a published website's link is broken for visitors (${siteUrl}):\n${result.text.split("\n").slice(1, 4).join("\n")}`);
    return result;
  } catch (error) {
    console.warn("[sites] the check of a published link stopped:", message(error));
    return describeLiveCheck(siteUrl, null, `the browser stopped: ${message(error).slice(0, 120)}`);
  }
}

async function runChecks(executablePath: string, siteUrl: string, paths: string[]) {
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
    for (const job of jobs) {
      if (Date.now() > deadline - LIMITS.pageMs / 2) break;
      reports.push(await checkPage(browser, siteUrl, job.path, job.device, job.device === "laptop" && job.path === "/" ? paths.slice(1) : null));
    }
    return reports;
  } finally {
    clearTimeout(stop);
    await browser.close().catch(() => {});
  }
}

async function checkPage(browser: Browser, siteUrl: string, path: string, device: PageReport["device"], clickTo: string[] | null): Promise<PageReport> {
  const report: PageReport = { path, device, status: null, errorScreen: false, blank: false, scriptErrors: [], consoleErrors: [], failedRequests: [] };
  const page = await browser.newPage();
  const origin = new URL(siteUrl).origin;
  let afterClick = false;
  const clickErrors: string[] = [];
  try {
    if (device === "phone") {
      await page.setUserAgent(MOBILE_UA);
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    } else {
      await page.setUserAgent(DESKTOP_UA);
      await page.setViewport({ width: 1366, height: 900 });
    }
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      void (async () => {
        try {
          const target = new URL(request.url());
          if (target.protocol === "data:" || target.protocol === "blob:") return await request.continue();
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
  return report;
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
