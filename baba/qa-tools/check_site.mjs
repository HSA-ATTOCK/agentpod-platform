// Visual check: node check_site.mjs <base-url> /about /menu ...  (screenshots in qa-shots/ next to this file; it prints their full paths)
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
const [base, ...rest] = process.argv.slice(2);
const pages = ["/", ...rest];
const SHOTS = fileURLToPath(new URL("./qa-shots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });
const browser = await puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: true });
let problems = 0;
for (const [width, height, size] of [[1440, 900, "desktop"], [390, 844, "phone"]]) {
  for (const path of pages) {
    const page = await browser.newPage();
    await page.setViewport({ width, height });
    const errors = [];
    page.on("pageerror", (e) => errors.push(`script error: ${e.message}`));
    // Errors a page catches and logs (a crash React catches shows the error screen and only logs it), blocked requests
    page.on("console", (m) => m.type() === "error" && !/^Failed to load resource/.test(m.text()) && errors.push(`browser error: ${m.text().split("\n")[0]}`));
    page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
    await page.goto(base.replace(/\/$/, "") + (path === "/" ? "" : path), { waitUntil: "networkidle0" });
    // A page can show, then crash a second later into Next.js's "This page couldn't load" screen: wait for that
    await new Promise((r) => setTimeout(r, 2500));
    if (await page.evaluate(() => /This page couldn[’']t load|Application error: a (client|server)-side exception/i.test(document.body?.innerText ?? ""))) {
      errors.push(`the page turned into the error screen "This page couldn't load" after it appeared: a script crashed (the errors listed here say why); visitors see a black error page`);
    }
    // Lazy images (next/image) only load near the screen: load them all, so they can be checked and show in the screenshots
    await page.evaluate(() => Promise.all([...document.images].map((img) => {
      if (img.loading === "lazy") img.loading = "eager";
      return img.complete ? null : new Promise((done) => { img.addEventListener("load", done, { once: true }); img.addEventListener("error", done, { once: true }); setTimeout(done, 10000); });
    })));
    const found = await page.evaluate(() => {
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const rgba = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "#000"; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
      const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
      const background = (el) => { for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.backgroundImage !== "none") return null; const c = rgba(s.backgroundColor); if (c[3] > 0.5) return c; } return [255, 255, 255, 1]; };
      const out = [];
      for (const el of document.querySelectorAll("body *")) {
        const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(" ").trim();
        const s = getComputedStyle(el);
        if (!text || el.closest('[role="note"]') || s.visibility === "hidden" || +s.opacity === 0 || !el.getClientRects().length) continue;
        const bg = background(el); if (!bg) continue; // text on an image or gradient: check it on the screenshot
        const a = lum(rgba(s.color)), b = lum(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        const large = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.66 && +s.fontWeight >= 700);
        if (ratio < (large ? 3 : 4.5)) out.push(`low contrast ${ratio.toFixed(1)}:1 (needs ${large ? 3 : 4.5}): "${text.slice(0, 50)}"`);
      }
      if (document.documentElement.scrollWidth > innerWidth + 1) out.push("page scrolls sideways (something is too wide)");
      if (document.querySelectorAll("h1").length !== 1) out.push(`${document.querySelectorAll("h1").length} h1 headings (should be 1)`);
      for (const img of document.querySelectorAll("img")) { if (!img.hasAttribute("alt")) out.push(`image without alt: ${img.src}`); if (!img.complete) out.push(`image still loading after 10 seconds (too big or too slow?): ${img.src}`); else if (!img.naturalWidth) out.push(`image doesn't load: ${img.src}`); }
      for (const r of performance.getEntriesByType("resource")) if (r.initiatorType === "img" && r.encodedBodySize > 600000) out.push(`heavy image (${Math.round(r.encodedBodySize / 1024)} KB, resize it): ${r.name}`);
      for (const f of document.querySelectorAll("iframe")) out.push(`embedded frame (Baba's hosting blocks it; use a link instead): ${f.src || "(no src)"}`);
      for (const form of document.querySelectorAll("form")) if (form.method === "post" && !/__BABA_FORM_ENDPOINT__/.test(form.getAttribute("action") || "")) out.push(`form not sent through Baba (action="${form.getAttribute("action") || ""}")`);
      const text = document.body.innerText.replace(/Website preview made with Baba.*/s, "");
      const unfinished = text.match(/\[[^\]]{3,60}\]|[^\n]{0,30}\b(placeholder|coming soon|lorem ipsum|to be (added|supplied|confirmed)|TBC|TODO)\b[^\n]{0,20}/gi);
      if (unfinished) out.push("visible unfinished text: " + [...new Set(unfinished.map((t) => t.trim()))].slice(0, 4).join(" | "));
      return out;
    });
    const name = `${size}-${path.replace(/^\/+|\/+$/g, "").replace(/\//g, "-") || "home"}`;
    const whole = `${SHOTS}${name}.png`;
    await page.screenshot({ path: whole, fullPage: true });
    // A tall full-page image is shrunk a lot before you see it, so also save screen-sized parts that stay sharp
    const total = await page.evaluate(() => document.documentElement.scrollHeight);
    const parts = [];
    for (let y = 0, n = 1; y < total && n <= 12; y += height, n++) {
      const part = `${SHOTS}${name}-part${n}.png`;
      await page.screenshot({ path: part, clip: { x: 0, y, width, height: Math.min(height, total - y) }, captureBeyondViewport: true });
      parts.push(part);
    }
    const all = [...new Set([...found, ...errors])];
    problems += all.length;
    console.log(`${all.length ? "PROBLEMS" : "OK"}  ${size} ${path}  look at: ${parts.join(" ")}  (whole page: ${whole})${all.map((p) => `\n  - ${p}`).join("")}`);
    await page.close();
  }
}
// The sizes in between (small phone, tablet, small laptop): no screenshots, only the sideways-scrolling check
for (const width of [320, 768, 1024]) {
  for (const path of pages) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 800 });
    await page.goto(base.replace(/\/$/, "") + (path === "/" ? "" : path), { waitUntil: "networkidle0" });
    const wide = await page.evaluate(() => {
      if (document.documentElement.scrollWidth <= innerWidth + 1) return null;
      // The outermost elements that stick out, skipping ones inside a box that clips or scrolls (a carousel)
      const out = (e) => e.getBoundingClientRect().right > innerWidth + 1;
      const clipped = (e) => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== "visible") return true; return false; };
      const name = (e) => e.tagName.toLowerCase() + (typeof e.className === "string" && e.className.trim() ? "." + e.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
      const culprits = [...document.querySelectorAll("body *")].filter((e) => out(e) && !clipped(e) && !(e.parentElement && e.parentElement !== document.body && out(e.parentElement)));
      return `page scrolls sideways (${document.documentElement.scrollWidth} px wide); sticking out: ${culprits.slice(0, 3).map(name).join(", ") || "(not found)"}`;
    });
    if (wide) {
      problems++;
      console.log(`PROBLEMS  ${width}px ${path}\n  - ${wide}`);
    }
    await page.close();
  }
}
await browser.close();
console.log(problems ? `${problems} problem(s) found` : "No problems found. Still look at every screenshot.");
