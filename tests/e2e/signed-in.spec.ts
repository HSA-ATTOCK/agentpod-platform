import { expect, test, type Page } from "@playwright/test";

/**
 * Signed-in checks, run only when E2E_EMAIL and E2E_PASSWORD are set: a dedicated test account
 * (e.g. e2e-ci@baba.test, approved, with no two-step verification). Never use a real person's account.
 */
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;
test.skip(!email || !password, "Set E2E_EMAIL and E2E_PASSWORD to run the signed-in tests.");
test.describe.configure({ mode: "serial" });

async function signIn(page: Page) {
  await page.goto("/sign-in");
  await page.getByLabel("Work email").fill(email!);
  await page.locator('input[type="password"]').first().fill(password!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/(ask|dashboard|pending)/, { timeout: 30_000 });
}

test("sign in and open the main pages", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signIn(page);
  expect(page.url(), "the test account must be approved").not.toContain("/pending");
  for (const path of ["/ask", "/dashboard", "/activity", "/workflows", "/integrations", "/memory", "/settings", "/profile"]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBeLessThan(400);
    await expect(page.locator("main").first(), path).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("pages still scroll after visiting Ask Baba (no cut-off pages)", async ({ page }) => {
  await signIn(page);
  await page.goto("/ask");
  await page.getByRole("link", { name: /dashboard/i }).first().click();
  await page.waitForURL(/\/dashboard/);
  const fill = await page.evaluate(() => document.documentElement.dataset.fillScreen ?? null);
  expect(fill).toBeNull();
});

test("Settings shows the phone notifications card", async ({ page }) => {
  await signIn(page);
  await page.goto("/settings?tab=notifications");
  await expect(page.getByText("Notifications on this device")).toBeVisible();
});
