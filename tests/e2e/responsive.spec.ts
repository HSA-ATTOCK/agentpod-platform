import { expect, test } from "@playwright/test";

/** Nothing on the public pages is wider than a small phone (no sideways scrolling). */
const PAGES = ["/", "/features", "/pricing", "/ai-agents", "/use-cases", "/connections", "/about", "/contact", "/privacy", "/terms", "/sign-in", "/sign-up", "/forgot-password"];

for (const path of PAGES) {
  test(`${path} fits a 360px-wide phone`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(path);
    await page.waitForLoadState("networkidle").catch(() => {});
    const overflow = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((el) => {
          const box = el.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) return false;
          // Things inside a sideways-scrolling box (tables, tab rows) are fine
          for (let p = el.parentElement; p; p = p.parentElement) {
            const style = getComputedStyle(p);
            if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) return false;
          }
          return box.right > width + 1 || box.left < -1;
        })
        .slice(0, 5)
        .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}`);
      return { scroll: document.documentElement.scrollWidth - width, wide };
    });
    expect(overflow.scroll, `page scrolls sideways; widest: ${overflow.wide.join(", ")}`).toBeLessThanOrEqual(1);
  });
}

test("text boxes are 16px on touch screens (iPhone doesn't zoom in)", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto("/sign-in");
  const size = await page.getByLabel("Work email").evaluate((el) => getComputedStyle(el).fontSize);
  expect(size).toBe("16px");
  await context.close();
});
