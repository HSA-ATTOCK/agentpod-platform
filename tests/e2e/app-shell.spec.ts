import { expect, test } from "@playwright/test";

/** Installing Baba as an app: manifest, service worker, offline screen, icons, page settings. */

test("the app manifest describes Baba", async ({ request }) => {
  const response = await request.get("/manifest.webmanifest");
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect(manifest.name).toBe("Baba");
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/ask");
  const purposes = manifest.icons.map((icon: { purpose?: string }) => icon.purpose);
  expect(purposes).toContain("maskable");
  for (const icon of manifest.icons as { src: string }[]) {
    const image = await request.get(icon.src);
    expect(image.ok(), icon.src).toBe(true);
    expect(image.headers()["content-type"]).toContain("image/png");
  }
});

test("the service worker is always re-checked by browsers", async ({ request }) => {
  const response = await request.get("/sw.js");
  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toContain("javascript");
  expect(response.headers()["cache-control"]).toContain("no-cache");
  const code = await response.text();
  expect(code).toContain('addEventListener("push"');
  expect(code).toContain('addEventListener("notificationclick"');
});

test("the offline screen is ready", async ({ page }) => {
  await page.goto("/offline.html");
  await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("pages carry the phone-app settings", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#0a0a0b");
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"], meta[name="mobile-web-app-capable"]').first()).toHaveAttribute("content", "yes");
  const touchIcon = await page.locator('link[rel="apple-touch-icon"]').first().getAttribute("href");
  expect(touchIcon).toBeTruthy();
});

test("the service worker installs and shows the offline screen without a connection", async ({ page, context }) => {
  await page.goto("/sign-in");
  const ready = await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    const registration = await navigator.serviceWorker.ready;
    return Boolean(registration.active);
  });
  expect(ready).toBe(true);
  await page.reload();
  await context.setOffline(true);
  await page.goto("/pricing").catch(() => {});
  await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
  await context.setOffline(false);
});

test("search engines: app pages are kept out, the site map is there", async ({ request }) => {
  const robots = await request.get("/robots.txt");
  expect(robots.ok()).toBe(true);
  const text = await robots.text();
  expect(text).toMatch(/Disallow: \/ask/);
  expect(text).toMatch(/Sitemap: https?:\/\//);
  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.ok()).toBe(true);
  expect(await sitemap.text()).toContain("<urlset");
});

test("security headers are set", async ({ request }) => {
  const response = await request.get("/sign-in");
  const headers = response.headers();
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["strict-transport-security"]).toContain("max-age=");
});

test("taps on the opening screen don't reach the sign-in boxes (no keyboard popping up)", async ({ page }) => {
  // Pretend Baba was opened from the Home Screen, so the opening screen shows
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query.includes("display-mode: standalone") ? ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList) : real(query);
  });
  await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
  const email = page.locator("#email");
  const tapEmail = async () => {
    const box = await email.boundingBox();
    if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  const focusedId = () => page.evaluate(() => document.activeElement?.id ?? "");

  // While it shows, and while it fades out: nothing gets the cursor
  await expect(page.locator("html")).toHaveAttribute("data-launch", "show");
  await tapEmail();
  expect(await focusedId()).not.toBe("email");
  await expect(page.locator("html")).toHaveAttribute("data-launch", "done", { timeout: 8000 });
  await tapEmail();
  expect(await focusedId()).not.toBe("email");

  // Once it has gone, the sign-in boxes work normally
  await expect(page.locator("#launch-screen")).toBeHidden();
  await page.waitForTimeout(600);
  await tapEmail();
  expect(await focusedId()).toBe("email");
});
