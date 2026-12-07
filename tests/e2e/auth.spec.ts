import { expect, test } from "@playwright/test";

test.describe("sign-in form", () => {
  test("says what's missing instead of sending an empty form", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Enter your email address.")).toBeVisible();
    await expect(page.getByText("Enter your password.")).toBeVisible();
  });

  test("checks the email address looks right", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Work email").fill("not-an-email");
    await page.locator('input[type="password"]').first().fill("something");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  });
});

test.describe("email link problems", () => {
  test("an expired link explains what to do", async ({ page }) => {
    await page.goto("/sign-in?error=expired");
    await expect(page.getByText(/That email link has expired or was already used/)).toBeVisible();
  });

  test("made-up error text is never shown", async ({ page }) => {
    const evil = "<script>alert(1)</script> Call 555-HACK";
    const alerts: string[] = [];
    page.on("dialog", (dialog) => {
      alerts.push(dialog.message());
      void dialog.dismiss();
    });
    await page.goto(`/sign-in?error=${encodeURIComponent(evil)}`);
    await expect(page.getByText("That link didn't work. Please try again.")).toBeVisible();
    await expect(page.getByText("555-HACK")).toHaveCount(0);
    expect(alerts).toEqual([]);
  });

  test("a sign-in link with no code goes back to sign-in with a message", async ({ page }) => {
    await page.goto("/auth/callback");
    await expect(page).toHaveURL(/\/sign-in\?error=expired/);
  });
});

test.describe("signed-out visitors", () => {
  for (const path of ["/ask", "/dashboard", "/settings", "/workflows", "/approvals", "/profile"]) {
    test(`${path} asks them to sign in first, then comes back`, async ({ page }) => {
      await page.goto(`${path}?from=test`);
      await expect(page).toHaveURL(/\/sign-in\?/);
      const next = new URL(page.url()).searchParams.get("next");
      expect(next).toBe(`${path}?from=test`);
    });
  }

  test("the admin area is hidden", async ({ page }) => {
    const response = await page.goto("/admin");
    // Either sent to sign-in or a 404: never the admin pages
    expect(page.url().includes("/sign-in") || response?.status() === 404).toBe(true);
    await expect(page.getByText("Platform admin")).toHaveCount(0);
  });
});

test.describe("APIs refuse signed-out requests", () => {
  const CASES: [string, string][] = [
    ["GET", "/api/push"],
    ["POST", "/api/push"],
    ["GET", "/api/account/export"],
    ["POST", "/api/insights"],
    ["POST", "/api/team/invites"],
  ];
  for (const [method, path] of CASES) {
    test(`${method} ${path}`, async ({ request }) => {
      const response = await request.fetch(path, { method, data: method === "POST" ? {} : undefined, maxRedirects: 0 });
      expect([401, 403, 307, 308]).toContain(response.status());
      if (response.status() >= 400) expect(response.headers()["content-type"]).toContain("application/json");
    });
  }

  test("the admin API refuses signed-out requests", async ({ request }) => {
    for (const path of ["/api/admin", "/api/admin/errors"]) {
      const response = await request.post(path, { data: { action: "delete", fingerprint: "x" } });
      expect(response.status(), path).toBe(401);
    }
  });
});

test("the passkey button explains how to get a passkey on a new device", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
  await expect(page.getByText(/First time\? Sign in with your email and password once/)).toBeVisible();

  // A device that has added or used a Baba passkey just shows the button
  await page.evaluate(() => localStorage.setItem("baba:passkey-on-device", "1"));
  await page.reload();
  await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
  await expect(page.getByText(/First time\?/)).toHaveCount(0);
});
