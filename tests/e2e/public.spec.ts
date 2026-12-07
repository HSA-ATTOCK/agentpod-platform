import { expect, test } from "@playwright/test";

/** The public website and sign-in pages load and show their main heading, with no browser errors. */
const PAGES = [
  { path: "/", heading: /./ },
  { path: "/features", heading: /./ },
  { path: "/pricing", heading: /./ },
  { path: "/about", heading: /./ },
  { path: "/contact", heading: /./ },
  { path: "/privacy", heading: /privacy/i },
  { path: "/terms", heading: /terms/i },
  { path: "/sign-in", heading: /./ },
  { path: "/sign-up", heading: /./ },
  { path: "/forgot-password", heading: /./ },
];

for (const { path, heading } of PAGES) {
  test(`${path} loads`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const response = await page.goto(path);
    expect(response?.status(), `status of ${path}`).toBeLessThan(400);
    await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText(heading);
    await expect(page).toHaveTitle(/Baba/);
    expect(errors, `browser errors on ${path}`).toEqual([]);
  });
}

test("an unknown page shows the 404 page", async ({ page }) => {
  const response = await page.goto("/this-page-does-not-exist");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: /couldn.t find that page/i })).toBeVisible();
  await expect(page.getByRole("link", { name: "Home page" })).toBeVisible();
});

test("old addresses people type are sent to the real pages", async ({ page }) => {
  await page.goto("/login");
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.goto("/register");
  await expect(page).toHaveURL(/\/sign-up$/);
});
