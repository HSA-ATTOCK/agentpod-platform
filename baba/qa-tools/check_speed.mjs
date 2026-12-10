// Speed, accessibility, SEO and best-practice scores (Lighthouse, phone settings): node check_speed.mjs <base-url> /menu /about ...
// Scores are 0-100. Aim for 90+ in accessibility, SEO and best practices and 80+ in performance; fix what it lists.
// (Performance is measured on this machine with a simulated slow phone network: use it to find problems, not as an exact number.)
import chromium from "@sparticuz/chromium";
import lighthouse from "lighthouse";
import puppeteer from "puppeteer-core";

const [base, ...rest] = process.argv.slice(2);
if (!base) throw new Error("Usage: node check_speed.mjs <base-url> /page ...");
const pages = ["/", ...rest];
const browser = await puppeteer.launch({ args: [...chromium.args, "--remote-debugging-port=0"], executablePath: await chromium.executablePath(), headless: true });
const port = Number(new URL(browser.wsEndpoint()).port);
const CATEGORIES = { performance: 80, accessibility: 90, "best-practices": 90, seo: 90 };
let low = 0;

for (const path of pages) {
  const url = base.replace(/\/$/, "") + (path === "/" ? "" : path);
  const result = await lighthouse(url, { port, output: "json", logLevel: "error", onlyCategories: Object.keys(CATEGORIES) });
  const { categories, audits } = result.lhr;
  // A page that asks search engines not to list it (noindex) loses SEO points on purpose
  const noindex = audits["is-crawlable"]?.score === 0;
  const scores = Object.entries(CATEGORIES).map(([id, target]) => {
    const score = Math.round((categories[id]?.score ?? 0) * 100);
    const counted = !(id === "seo" && noindex);
    if (score < target && counted) low++;
    return `${categories[id]?.title ?? id} ${score}${score < target ? (counted ? ` (below ${target})` : " (not counted: noindex)") : ""}`;
  });
  console.log(`${path}: ${scores.join(" | ")}`);
  if (noindex) console.log("  - This page asks search engines not to list it (noindex): right for a thank-you page, a mistake on any other page.");
  // What to fix: failed audits that count towards a score, worst first
  const failing = Object.values(categories)
    .flatMap((c) => c.auditRefs.filter((r) => r.weight > 0).map((r) => audits[r.id]))
    .filter((a, i, all) => a && a.score !== null && a.score < 0.9 && all.findIndex((b) => b?.id === a.id) === i)
    .sort((a, b) => a.score - b.score)
    .slice(0, 8);
  for (const a of failing) console.log(`  - ${a.title}${a.displayValue ? ` (${a.displayValue})` : ""}`);
  const metrics = ["largest-contentful-paint", "cumulative-layout-shift", "total-blocking-time"].map((id) => audits[id]?.displayValue && `${audits[id].title}: ${audits[id].displayValue}`).filter(Boolean);
  if (metrics.length) console.log(`  ${metrics.join(" · ")}`);
}
await browser.close();
console.log(low ? `${low} score(s) below target: fix the items listed, then run again.` : "All scores on target.");
