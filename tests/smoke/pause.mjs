// npm run smoke:pause: a real check, with real Claude in a real browser, of a chat that pauses at its
// spending cap, a reload while it's paused, Continue, and a reload while Baba carries on.
//
// GitHub runs it every night (.github/workflows/nightly.yml); run it by hand after changing anything
// about pausing, Continue or reloading. It signs in as the smoke test account (npm run smoke:setup)
// and:
//   1. notes the workspace's "Spending cap per conversation" (Settings → AI & spending) and lowers it
//      to $0.01 (SMOKE_PAUSE_CAP), so the first reply already reaches it;
//   2. starts a new chat on Haiku 5.5 · Low with a small task, and waits for "Paused at the spending
//      cap" (one card);
//   3. reloads: the chat is still paused, with one card and no reply sent twice;
//   4. puts the cap back as it was (always, also when a step fails);
//   5. presses Continue on the card (the smallest amount), reloads while Baba is working, and waits
//      for the task to finish with its code word;
//   6. reloads again: the card says "Continued", the code word is there once, nothing is paused;
// then deletes the chat. It costs a few cents (Haiku 5.5 · Low, one short task).
//
// Settings (from .env.local or the environment): SMOKE_URL, SMOKE_EMAIL, SMOKE_PASSWORD and
// SMOKE_HEADED as for npm run smoke, and SMOKE_PAUSE_CAP (the lowered cap in dollars, 0.01 to 0.10).
// A failure saves a screenshot to test-results/pause-failure.png.
import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { stepFailure } from "./smoke.mjs";

const MINUTE = 60_000;

/** The lowered cap from SMOKE_PAUSE_CAP: $0.01 by default, never more than $0.10 (the test must pause). */
export function pauseCapFrom(env) {
  const raw = (env.SMOKE_PAUSE_CAP ?? "").trim();
  if (!raw) return 0.01;
  const usd = Number(raw);
  if (!Number.isFinite(usd) || usd < 0.01 || usd > 0.1) throw new Error(`SMOKE_PAUSE_CAP "${raw}" must be an amount in dollars from 0.01 to 0.10.`);
  return Math.round(usd * 100) / 100;
}

/**
 * The cap read from the Settings field, to put back afterwards. Refuses anything that isn't a
 * plain amount Settings itself would save, so the test never leaves a wrong cap behind.
 */
export function savedCapFrom(text) {
  const value = String(text ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error(`couldn't read the spending cap per conversation (the field shows "${value}")`);
  const usd = Number(value);
  if (usd < 0.01 || usd > 1000) throw new Error(`the spending cap per conversation reads $${value}, outside what Settings allows`);
  return usd.toFixed(2);
}

/** How many times `word` appears in the chat's replies (it must be once). */
export function countWord(texts, word) {
  return texts.reduce((n, text) => n + (String(text).split(word).length - 1), 0);
}

/**
 * Runs the test. Returns { ok, steps, capRestored }. Never throws.
 * `setupContext`, `signedIn` and `checkHealth` as for smoke() (tests/smoke/smoke.mjs).
 */
export async function pauseTest({
  baseUrl = "http://localhost:3000",
  email,
  password,
  headed = false,
  log = console.log,
  setupContext,
  signedIn = false,
  checkHealth = true,
  pauseCapUsd = 0.01,
  turnTimeoutMs = 5 * MINUTE,
} = {}) {
  baseUrl = baseUrl.replace(/\/$/, "");
  const runId = `${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 90 + 10)}`;
  const code = `OSPREY${Math.floor(1000 + Math.random() * 9000)}`;
  const title = `Pause test ${runId}`;
  const steps = [];
  const pageErrors = [];
  let originalCap = null;
  let capLowered = false;
  let capRestored = false;
  let chatCreated = false;

  const step = async (name, fn) => {
    const started = Date.now();
    try {
      const detail = await fn();
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      steps.push({ name, ok: true, seconds, detail });
      log(`  ✓ ${name} (${seconds}s)${detail ? `: ${detail}` : ""}`);
    } catch (error) {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const message = stepFailure(error);
      steps.push({ name, ok: false, seconds, detail: message });
      log(`  ✗ ${name} (${seconds}s): ${message}`);
      throw error;
    }
  };

  const browser = await chromium.launch({ headless: !headed });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: baseUrl });
  if (setupContext) await setupContext(context);
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", (dialog) => void dialog.accept()); // "Delete this chat?"

  const fromBaba = page.locator('[data-from="baba"]');
  const pill = page.getByRole("button", { name: /^Model:/ });
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  const pausedCards = () => page.getByRole("region", { name: "Paused at spending cap" });
  const continued = () => page.getByText("Continued — Baba picked up where it stopped.");

  /** Settings → AI & spending: sets the cap per conversation and saves; returns what was there. */
  async function setCap(usd) {
    await page.goto("/settings?tab=ai");
    const field = page.locator("#cap-task");
    await field.waitFor({ timeout: 60_000 });
    const before = await field.inputValue();
    await field.fill(usd);
    await page.getByRole("button", { name: "Save spending settings" }).click();
    await page.getByText(/Spending settings saved|Saved\. Baba's platform limit/).first().waitFor({ timeout: 30_000 });
    return before;
  }
  async function openTestChat() {
    const entry = page.getByRole("button", { name: new RegExp(title) }).first();
    await entry.waitFor({ timeout: 30_000 });
    if ((await entry.getAttribute("aria-current")) === "page") return;
    await entry.click();
    await page.getByRole("button", { name: new RegExp(title), current: "page" }).first().waitFor({ timeout: 15_000 });
  }
  async function reloadChat() {
    await page.waitForTimeout(3000); // the chat saves a moment after each change
    await page.reload();
    await page.locator("#composer-input").waitFor({ timeout: 60_000 });
    await openTestChat();
  }
  async function restoreCap() {
    if (!capLowered || capRestored || !originalCap) return;
    await setCap(originalCap);
    capRestored = true;
  }

  let ok = false;
  try {
    log(`Pause test ${runId} against ${baseUrl}`);
    if (checkHealth) {
      await step("The app answers", async () => {
        const response = await page.request.get(`${baseUrl}/api/health`);
        if (!response.ok()) throw new Error(`/api/health answered ${response.status()}`);
      });
    }
    if (!signedIn) {
      await step("Sign in", async () => {
        if (!email || !password) throw new Error("Set SMOKE_EMAIL and SMOKE_PASSWORD (npm run smoke:setup makes the account).");
        await page.goto("/sign-in");
        await page.getByLabel("Work email").fill(email);
        await page.locator('input[type="password"]').first().fill(password);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await page.waitForURL(/\/(ask|dashboard|pending|two-step|mfa)/, { timeout: 30_000 });
        if (!/\/(ask|dashboard)/.test(page.url())) throw new Error(`Signed in but landed on ${new URL(page.url()).pathname} (run npm run smoke:setup)`);
      });
    }

    await step(`Lower the cap per conversation to $${pauseCapUsd.toFixed(2)}`, async () => {
      await page.goto("/settings?tab=ai");
      const field = page.locator("#cap-task");
      await field.waitFor({ timeout: 60_000 });
      originalCap = savedCapFrom(await field.inputValue());
      capLowered = true; // from here on, the cap is put back whatever happens
      await setCap(pauseCapUsd.toFixed(2));
      return `was $${originalCap}`;
    });

    await step("A chat pauses at the cap", async () => {
      await page.goto("/ask");
      await page.locator("#composer-input").waitFor({ timeout: 60_000 });
      const newChat = page.getByRole("button", { name: /New chat/ }).or(page.getByRole("link", { name: /New chat/ })).first();
      if (await newChat.isVisible().catch(() => false)) await newChat.click();
      await pill.click();
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("radio", { name: /^Haiku 5\.5/ }).check();
      await sheet.getByRole("radio", { name: /^Low/ }).check();
      await sheet.getByRole("button", { name: "Done" }).click();
      await sheet.waitFor({ state: "hidden" });
      await page
        .locator("#composer-input")
        .fill(`${title}. Write three short numbered tips for keeping a small shop tidy, then on its own last line write the code word ${code}. Do it yourself, without any specialist.`);
      await page.keyboard.press("Enter");
      chatCreated = true;
      await pausedCards().first().waitFor({ timeout: turnTimeoutMs });
      await stop.waitFor({ state: "detached", timeout: 60_000 });
      const cards = await pausedCards().count();
      if (cards !== 1) throw new Error(`${cards} paused cards`);
      if (countWord(await fromBaba.allTextContents(), code)) return "Baba finished before the cap (the code word is there); the pause card still showed";
    });

    await step("Still paused after a reload", async () => {
      await reloadChat();
      await pausedCards().first().waitFor({ timeout: 60_000 });
      const cards = await pausedCards().count();
      if (cards !== 1) throw new Error(`${cards} paused cards after reloading`);
      if (await stop.isVisible().catch(() => false)) throw new Error("the chat shows Baba as working while it's paused");
    });

    await step("Put the cap back", async () => {
      await restoreCap();
      return `$${originalCap}`;
    });

    await step("Continue, and reload while Baba works", async () => {
      await reloadChat();
      const card = pausedCards().first();
      await card.waitFor({ timeout: 60_000 });
      const buttons = card.getByRole("button");
      await buttons.first().click(); // "Continue task", or the smallest "+$…"
      await continued().first().waitFor({ timeout: 30_000 });
      // Reload as soon as Baba is working (or straight away if it's already done)
      await stop.waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
      await reloadChat();
      await page
        .waitForFunction((word) => [...document.querySelectorAll('[data-from="baba"]')].some((el) => el.textContent?.includes(word)), code, { timeout: turnTimeoutMs })
        .catch(async () => {
          const last = ((await fromBaba.last().textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
          throw new Error(`Baba didn't finish with the code word ${code} after Continue and a reload (last: "${last}")`);
        });
      await stop.waitFor({ state: "detached", timeout: turnTimeoutMs });
    });

    await step("Everything is right after another reload", async () => {
      await reloadChat();
      await continued().first().waitFor({ timeout: 60_000 });
      const open = await pausedCards().count();
      if (open) throw new Error(`${open} paused card(s) still open after the task finished`);
      const times = countWord(await fromBaba.allTextContents(), code);
      if (times !== 1) throw new Error(`the code word is shown ${times} times (a reply was repeated or lost)`);
      if (await page.getByText("This chat is paused at its spending cap").count()) throw new Error("the chat still says it's paused");
    });

    await step("No errors in the page", async () => {
      if (pageErrors.length) throw new Error(pageErrors.slice(0, 3).join(" | "));
    });
    ok = true;
  } catch {
    try {
      mkdirSync("test-results", { recursive: true });
      await page.screenshot({ path: "test-results/pause-failure.png", fullPage: true });
      log("  A screenshot of the failure is in test-results/pause-failure.png");
    } catch {
      // no screenshot
    }
  } finally {
    // The cap goes back however the test ended
    try {
      await restoreCap();
    } catch (error) {
      log(`  ✗ COULDN'T PUT THE CAP BACK to $${originalCap}: set it by hand in Settings → AI & spending (${stepFailure(error)})`);
    }
    if (chatCreated) {
      try {
        await page.goto("/ask");
        await openTestChat();
        await page.getByRole("button", { name: "Conversation options" }).click({ timeout: 10_000 });
        await page.getByRole("menuitem", { name: "Delete" }).or(page.getByRole("button", { name: "Delete" })).first().click({ timeout: 10_000 });
        await page.waitForTimeout(1500);
        log("  · Deleted the test chat");
      } catch {
        log('  · Couldn\'t delete the test chat (delete it by hand: its title starts with "Pause test")');
      }
    }
    await browser.close();
  }
  if (capLowered && !capRestored) ok = false;
  log(ok ? "Pause test passed." : "Pause test FAILED.");
  return { ok, steps, capRestored: !capLowered || capRestored };
}

// npm run smoke:pause
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (!process.env.SMOKE_EMAIL || !process.env.SMOKE_PASSWORD) {
    console.error("✗ Set SMOKE_EMAIL and SMOKE_PASSWORD first: npm run smoke:setup makes the test account and saves them in .env.local.");
    process.exit(1);
  }
  const result = await pauseTest({
    baseUrl: process.env.SMOKE_URL || "http://localhost:3000",
    email: process.env.SMOKE_EMAIL,
    password: process.env.SMOKE_PASSWORD,
    headed: process.env.SMOKE_HEADED === "1",
    pauseCapUsd: pauseCapFrom(process.env),
  });
  process.exit(result.ok ? 0 : 1);
}
