/*
 * Draws the iPhone / iPad launch pictures in public/splash (node scripts/splash-images.mjs).
 * Same layout and colours as the animated opening screen (launch-screen.tsx + globals.css),
 * so the phone's picture turns into the animation without a jump. Needs Playwright.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(root, "src/config/splash.ts"), "utf8");
const devices = [...src.matchAll(/^\s*\[(\d+), (\d+), (\d+)\],/gm)].map((m) => m.slice(1).map(Number));
const font = fs.readFileSync(path.join(root, "node_modules/geist/dist/fonts/geist-sans/Geist-SemiBold.woff2")).toString("base64");

const html = `<!doctype html><html><head><style>
@font-face { font-family: Geist; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 600; }
html, body { margin: 0; height: 100%; background: #0a0a0b; }
body { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 22px; color: #a3e635; }
.mark { display: flex; width: 104px; height: 104px; align-items: center; justify-content: center; box-sizing: border-box;
  border: 2px solid rgb(163 230 53 / 0.35); border-radius: 26px; background: rgb(163 230 53 / 0.15); }
svg { width: 58px; height: 58px; }
.name { font-family: Geist; font-size: 30px; font-weight: 600; line-height: 36px; letter-spacing: -0.02em; color: #fafafa; -webkit-font-smoothing: antialiased; }
</style></head><body>
<div class="mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
<path d="M12 20v2M12 2v2M17 20v2M17 2v2M2 12h2M2 17h2M2 7h2M20 12h2M20 17h2M20 7h2M7 20v2M7 2v2"/><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="8" y="8" width="8" height="8" rx="1"/></svg></div>
<div class="name">Baba</div></body></html>`;

await (async () => {
  const browser = await chromium.launch();
  const out = path.join(root, "public/splash");
  fs.mkdirSync(out, { recursive: true });
  for (const [w, h, r] of devices) {
    const shapes = w >= 744 ? [[w, h], [h, w]] : [[w, h]];
    for (const [vw, vh] of shapes) {
      const page = await browser.newPage({ viewport: { width: vw, height: vh }, deviceScaleFactor: r });
      await page.setContent(html);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(out, `${vw * r}x${vh * r}.png`) });
      await page.close();
    }
  }
  await browser.close();
  console.log(`Drew ${fs.readdirSync(out).length} launch pictures in public/splash`);
})();
