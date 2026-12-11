import "server-only";
import { lookup } from "node:dns/promises";
import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { isBabaHost } from "@/lib/app-host";
import { privateAddress } from "@/lib/integrations/databases";
import type { Got } from "./import";

/**
 * Fallback for websites that build their pages in the browser (Wix, Squarespace, React apps…):
 * their HTML is almost empty, so we open the page in a headless Chromium on Baba's server, let
 * its scripts run, scroll to trigger lazy content, and read the finished page.
 *
 * Only used when Chromium is installed (the Docker image adds it; CHROMIUM_PATH overrides).
 * One page at a time across the whole server (it's memory-hungry), every request the page makes
 * is checked against private addresses, and pictures, video and fonts aren't downloaded.
 */

const CANDIDATES = [process.env.CHROMIUM_PATH, "/usr/bin/chromium-browser", "/usr/bin/chromium", "/usr/lib/chromium/chromium"].filter(Boolean) as string[];

export function chromiumPath() {
  return CANDIDATES.find((path) => existsSync(path)) ?? null;
}

const hostChecks = new Map<string, { at: number; check: Promise<boolean> }>();
/** Answers are kept a short time only, so a name can't pass once and later point somewhere private. */
const HOST_CHECK_MS = 30_000;
/** True when the host only resolves to public addresses and isn't Baba's own website. */
export function publicHost(host: string) {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) return Promise.resolve(!privateAddress(bare));
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(bare)) return Promise.resolve(false);
  if (isBabaHost(bare)) return Promise.resolve(false);
  const cached = hostChecks.get(bare);
  if (cached && Date.now() - cached.at < HOST_CHECK_MS) return cached.check;
  const check = lookup(bare, { all: true })
    .then((addresses) => addresses.length > 0 && !addresses.some((a) => privateAddress(a.address)))
    .catch(() => false);
  hostChecks.delete(bare);
  hostChecks.set(bare, { at: Date.now(), check });
  if (hostChecks.size > 500) hostChecks.delete(hostChecks.keys().next().value!);
  return check;
}

// One browser at a time for the whole server (website import and the check of a published site's link)
let queue: Promise<unknown> = Promise.resolve();
export function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => {});
  return run;
}

export function renderPage(url: string, deadline: number): Promise<Got | null> {
  const executablePath = chromiumPath();
  if (!executablePath) return Promise.resolve(null);
  return oneAtATime(async () => {
    const budget = Math.min(30_000, deadline - Date.now());
    if (budget < 5_000) return null;
    const { default: puppeteer } = await import("puppeteer-core");
    const browser = await puppeteer.launch({
      executablePath,
      headless: true,
      // Containers (AWS Fargate) can't give Chromium its own sandbox; the page is still limited below
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run", "--no-zygote", "--disable-extensions", "--mute-audio"],
    });
    const timer = setTimeout(() => void browser.close().catch(() => {}), budget + 5_000);
    try {
      const page = await browser.newPage();
      await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36 BabaSiteImport/1.0");
      await page.setViewport({ width: 1366, height: 900 });
      await page.setRequestInterception(true);
      page.on("request", (request) => {
        void (async () => {
          try {
            const target = new URL(request.url());
            const type = request.resourceType();
            if (target.protocol === "data:" || target.protocol === "blob:") return request.continue();
            const allowed =
              (target.protocol === "https:" || target.protocol === "http:") &&
              (!target.port || target.port === "80" || target.port === "443") &&
              !["image", "media", "font", "websocket", "eventsource", "manifest"].includes(type) &&
              (await publicHost(target.hostname));
            return allowed ? request.continue() : request.abort("blockedbyclient");
          } catch {
            return request.abort("blockedbyclient").catch(() => {});
          }
        })();
      });
      const response = await page.goto(url, { waitUntil: "networkidle2", timeout: Math.max(5_000, budget - 6_000) }).catch(() => null);
      // Scroll down in steps so content that appears on scroll gets loaded
      await page
        .evaluate(async () => {
          for (let y = 0; y < document.body.scrollHeight && y < 30_000; y += 800) {
            window.scrollTo(0, y);
            await new Promise((r) => setTimeout(r, 120));
          }
          window.scrollTo(0, 0);
        })
        .catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
      const html = await page.content();
      return {
        url: page.url() || url,
        status: response?.status() ?? 200,
        type: "text/html",
        body: new TextEncoder().encode(html),
      };
    } catch (e) {
      console.warn("website import: browser couldn't read", url.slice(0, 200), e instanceof Error ? e.message : e);
      return null;
    } finally {
      clearTimeout(timer);
      await browser.close().catch(() => {});
    }
  });
}
