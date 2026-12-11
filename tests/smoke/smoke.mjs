// npm run smoke: a real end-to-end check of Baba with real Claude, in a real browser.
//
// Run it before each release (and GitHub runs it after each deploy, see .github/workflows/deploy.yml).
// It signs in as the smoke test account (npm run smoke:setup makes it) and, in one new chat:
//   1. picks Haiku 5.5 · Low (the cheapest) and gets a reply,
//   2. has Baba make a small file and downloads it,
//   3. asks for a change that needs approval (renaming the test workspace), approves it, and checks
//      the card isn't shown twice and Baba carries on,
//   4. switches the chat's model part-way (to Sonnet 5.5 · Low, or SMOKE_SECOND_MODEL) and checks Baba
//      still remembers the chat,
//   5. reloads and checks everything was saved (messages, the model, one approval card),
// then deletes the chat. It costs a few cents (Baba's usual cost for 4 short messages).
//
// Settings (from .env.local or the environment):
//   SMOKE_URL       the app to test (default http://localhost:3000; e.g. https://app.example.com)
//   SMOKE_EMAIL     the test account (made by npm run smoke:setup)
//   SMOKE_PASSWORD
//   SMOKE_HEADED=1  watch it in a visible browser
//   SMOKE_SECOND_MODEL  the model for step 4, as the picker shows it (default "Sonnet 5.5 · Low"; for a
//                   test on the cheapest model only, "Haiku 5.5 · Medium")
// A failure saves a screenshot to test-results/smoke-failure.png.
import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const MINUTE = 60_000;
const FIRST_MODEL = { model: "Haiku 5.5", effort: "Low" };
const PICKER_MODELS = ["Opus 5.5", "Sonnet 5.5", "Haiku 5.5"];
const PICKER_EFFORTS = ["Low", "Medium", "High"];

/** Step 4's model from SMOKE_SECOND_MODEL ("Haiku 5.5 · Medium"): one the picker offers, other than the first. */
export function secondModelFrom(env) {
  const raw = (env.SMOKE_SECOND_MODEL ?? "").trim();
  if (!raw) return { model: "Sonnet 5.5", effort: "Low" };
  const [model, effort] = raw.split("·").map((part) => part.trim());
  if (!PICKER_MODELS.includes(model) || !PICKER_EFFORTS.includes(effort)) {
    throw new Error(`SMOKE_SECOND_MODEL "${raw}" isn't one the picker offers: write it like "Haiku 5.5 · Medium" (${PICKER_MODELS.join(", ")}; ${PICKER_EFFORTS.join(", ")}).`);
  }
  if (model === FIRST_MODEL.model && effort === FIRST_MODEL.effort) throw new Error(`SMOKE_SECOND_MODEL must differ from the first model (${FIRST_MODEL.model} · ${FIRST_MODEL.effort}).`);
  return { model, effort };
}

/**
 * A failed step's message: the first line, and for a Playwright timeout what it was waiting for
 * (two waits in one step otherwise read the same), and whether the thing was there all along.
 */
export function stepFailure(error) {
  if (!(error instanceof Error)) return String(error);
  const [first, ...rest] = error.message.split("\n");
  const waiting = rest.map((line) => line.trim().match(/^- (waiting for .+)$/)?.[1]).find(Boolean);
  if (!waiting) return first;
  const stillThere = / to be (detached|hidden)$/.test(waiting) && rest.some((line) => /locator resolved to visible/.test(line));
  return `${first} (${waiting}${stillThere ? "; it was still there" : ""})`;
}

/**
 * Runs the smoke test. Returns { ok, steps, cost }. Never throws.
 * For tests of this script: `setupContext(context)` runs before the page opens, `signedIn` skips
 * signing in (the context already has a session), `checkWorkspaceName` / `checkHealth: false` skip those checks.
 * `secondModel` is the model step 4 switches to (see secondModelFrom).
 */
export async function smoke({
  baseUrl = "http://localhost:3000",
  email,
  password,
  headed = false,
  log = console.log,
  setupContext,
  signedIn = false,
  checkWorkspaceName = true,
  checkHealth = true,
  turnTimeoutMs = 5 * MINUTE,
  secondModel = { model: "Sonnet 5.5", effort: "Low" },
} = {}) {
  const second = `${secondModel.model} · ${secondModel.effort}`;
  const first = `${FIRST_MODEL.model} · ${FIRST_MODEL.effort}`;
  baseUrl = baseUrl.replace(/\/$/, "");
  const runId = `${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 90 + 10)}`;
  const code = `KESTREL${Math.floor(1000 + Math.random() * 9000)}`;
  const fileName = `smoke-${runId}.txt`;
  const workspaceName = `Baba smoke test ${runId}`;
  const steps = [];
  const pageErrors = [];
  let cost = null;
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
  const fromMe = page.locator('[data-from="me"]');
  const pill = page.getByRole("button", { name: /^Model:/ });
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  const babaSays = (text) => fromBaba.filter({ hasText: text });

  /** Waits for Baba to finish the current turn: the Stop button comes and goes. */
  async function turnFinished({ appear = 15_000 } = {}) {
    await stop.waitFor({ state: "visible", timeout: appear }).catch(() => {});
    await stop.waitFor({ state: "detached", timeout: turnTimeoutMs });
    const errors = await page.locator('[role="alert"]').filter({ hasNotText: /^$/ }).allTextContents();
    const chatErrors = errors.filter((t) => /Baba|couldn't|failed|error|limit|cap/i.test(t));
    if (chatErrors.length) throw new Error(`Baba showed an error: ${chatErrors.at(-1).trim().slice(0, 200)}`);
  }
  async function send(text) {
    await page.locator("#composer-input").fill(text);
    await page.keyboard.press("Enter");
  }
  async function pickModel(model, effort) {
    await pill.click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("radio", { name: new RegExp(`^${model.replace(".", "\\.")}`) }).check();
    await sheet.getByRole("radio", { name: new RegExp(`^${effort}`) }).check();
    await sheet.getByRole("button", { name: "Done" }).click();
    await sheet.waitFor({ state: "hidden" });
  }
  const pillText = async () => ((await pill.textContent()) ?? "").replace(/\s+/g, " ").trim();
  const approvalCards = () => page.getByRole("region", { name: /^Approval request/ }).filter({ hasText: runId });
  /** Opens the test chat from the chat list (after a reload the app starts on a new chat). */
  async function openTestChat() {
    const entry = page.getByRole("button", { name: new RegExp(`Smoke test ${runId}`) }).first();
    if ((await entry.getAttribute("aria-current", { timeout: 15_000 })) === "page") return;
    await entry.click();
    await page.getByRole("button", { name: new RegExp(`Smoke test ${runId}`), current: "page" }).first().waitFor({ timeout: 15_000 });
  }

  let ok = false;
  try {
    log(`Smoke test ${runId} against ${baseUrl}`);
    if (checkHealth) {
      await step("The app answers", async () => {
        const response = await page.request.get(`${baseUrl}/api/health`);
        if (!response.ok()) throw new Error(`/api/health answered ${response.status()}: ${(await response.text()).slice(0, 200)}`);
        const { version } = await response.json().catch(() => ({}));
        return version ? `version ${version}` : "version unknown (not built by the deploy workflow)";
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
        if (!/\/(ask|dashboard)/.test(page.url())) throw new Error(`Signed in but landed on ${new URL(page.url()).pathname} (the account must be approved, without two-step verification: run npm run smoke:setup)`);
      });
    }

    await step(`Start a new chat on ${first}`, async () => {
      await page.goto("/ask");
      await page.locator("#composer-input").waitFor();
      const newChat = page.getByRole("button", { name: /New chat/ }).or(page.getByRole("link", { name: /New chat/ })).first();
      if (await newChat.isVisible().catch(() => false)) await newChat.click();
      await pickModel(FIRST_MODEL.model, FIRST_MODEL.effort);
      const label = await pillText();
      if (!label.includes(first)) throw new Error(`the model button shows "${label}"`);
    });

    await step("Baba replies", async () => {
      await send(`Smoke test ${runId}. Please remember this code word for later: ${code}. For now, just tell me: what is 6 times 7? Reply with only the number.`);
      chatCreated = true;
      await turnFinished();
      await babaSays("42").first().waitFor({ timeout: 30_000 });
      return "6 × 7 = 42";
    });

    await step("Baba makes a file, and it downloads", async () => {
      await send(`Create a plain text file named ${fileName} that contains only the code word, save it in /mnt/session/outputs/ so I can download it, then reply "saved". Do it yourself, without any specialist.`);
      await turnFinished();
      const card = fromBaba.filter({ hasText: fileName }).filter({ has: page.locator("a[download]") }).first();
      await card.waitFor({ timeout: 60_000 });
      const href = await card.locator("a[download]").first().getAttribute("href");
      if (!href) throw new Error("the file card has no download link");
      // Fetched inside the signed-in page, with the app's own check first (as the link does)
      const got = await page.evaluate(async (url) => {
        const check = await fetch(`${url}${url.includes("?") ? "&" : "?"}check=1`, { cache: "no-store" }).then((r) => r.json());
        if (!check.ok) return { problem: check.reason ?? "the app says it can't be downloaded" };
        const response = await fetch(url, { cache: "no-store" });
        return { status: response.status, disposition: response.headers.get("content-disposition") ?? "", text: await response.text() };
      }, href);
      if (got.problem) throw new Error(`the file can't be downloaded: ${got.problem}`);
      if (got.status !== 200) throw new Error(`the download answered ${got.status}`);
      if (!/attachment/i.test(got.disposition)) throw new Error(`the file isn't sent as a download (${got.disposition || "no Content-Disposition"})`);
      if (!got.text.includes(code)) throw new Error(`the file doesn't contain the code word (it has: ${got.text.slice(0, 80) || "nothing"})`);
      return `${fileName}, ${got.text.length} bytes`;
    });

    await step("A change waits for approval, once", async () => {
      await send(`Please rename this workspace to "${workspaceName}". I'll approve it.`);
      await approvalCards().first().waitFor({ timeout: turnTimeoutMs });
      await turnFinished({ appear: 2_000 }); // already running: just let it pause for the OK
      const count = await approvalCards().count();
      if (count !== 1) throw new Error(`${count} approval cards for one change`);
    });

    await step("Approving it lets Baba carry on", async () => {
      const card = approvalCards().first();
      const before = await fromBaba.count();
      await card.getByRole("button", { name: "Approve" }).click();
      await card.getByText(/Approved/).first().waitFor({ timeout: 30_000 });
      await turnFinished();
      // Baba says something after the change (its own words vary)
      await page
        .waitForFunction((n) => document.querySelectorAll('[data-from="baba"]').length > n, before, { timeout: 2 * MINUTE })
        .catch(() => {
          throw new Error("Baba said nothing after the change was approved");
        });
      const cards = await approvalCards().count();
      if (cards !== 1) throw new Error(`${cards} approval cards after approving (shown again?)`);
      const leftover = await page.getByText("This was already decided").count();
      if (leftover) throw new Error('"This was already decided" is shown');
    });

    await step(`Switch the chat to ${second} part-way`, async () => {
      await pickModel(secondModel.model, secondModel.effort);
      const pending = await pillText();
      if (!pending.includes(second)) throw new Error(`the model button shows "${pending}"`);
      const mentionsBefore = await babaSays(code).count();
      await send("What was the code word I asked you to remember at the start of this chat? Reply with only the code word.");
      await turnFinished();
      await page.waitForFunction(
        ([word, n]) => [...document.querySelectorAll('[data-from="baba"]')].filter((el) => el.textContent?.includes(word)).length > n,
        [code, mentionsBefore],
        { timeout: 30_000 },
      ).catch(async () => {
        const last = ((await fromBaba.filter({ hasNotText: /^Completed in / }).last().textContent()) ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
        throw new Error(`Baba didn't repeat the code word ${code} on the new model (its last reply: "${last}")`);
      });
      const label = await pillText();
      if (!label.includes(second) || label.includes(first)) throw new Error(`after the switch the model button shows "${label}"`);
      return "Baba still knew the code word on the new model";
    });

    await step("Everything is still there after a reload", async () => {
      await page.waitForTimeout(3000); // the chat saves a moment after each change
      await page.reload();
      await page.locator("#composer-input").waitFor();
      await openTestChat();
      await babaSays("42").first().waitFor({ timeout: 30_000 });
      const mine = await fromMe.count();
      if (mine !== 4) throw new Error(`${mine} of my 4 messages are shown`);
      const cards = await approvalCards().count();
      if (cards !== 1) throw new Error(`${cards} approval cards after reloading`);
      if (!(await approvalCards().first().getByText(/Approved/).count())) throw new Error("the approval card no longer shows Approved");
      const label = await pillText();
      if (!label.includes(second)) throw new Error(`after reloading the model button shows "${label}"`);
      if (checkWorkspaceName && !(await page.getByText(workspaceName).count())) throw new Error(`the workspace isn't called "${workspaceName}"`);
      // The cost shows in Task details once Claude has reported it (not waited for)
      const costSection = page.locator("section", { has: page.getByRole("heading", { name: "Cost so far" }) }).first();
      cost = (await costSection.count()) ? ((await costSection.textContent())?.match(/\$\d[\d,]*\.\d\d/)?.[0] ?? null) : null;
      return cost ? `this run cost ${cost}` : undefined;
    });

    await step("No errors in the page", async () => {
      if (pageErrors.length) throw new Error(pageErrors.slice(0, 3).join(" | "));
    });
    ok = true;
  } catch {
    try {
      mkdirSync("test-results", { recursive: true });
      await page.screenshot({ path: "test-results/smoke-failure.png", fullPage: true });
      log("  A screenshot of the failure is in test-results/smoke-failure.png");
    } catch {
      // no screenshot
    }
  } finally {
    // Tidy up: the chat goes (the renamed test workspace stays; the next run renames it again)
    if (chatCreated) {
      try {
        await openTestChat().catch(() => {});
        await page.getByRole("button", { name: "Conversation options" }).click({ timeout: 10_000 });
        await page.getByRole("menuitem", { name: "Delete" }).or(page.getByRole("button", { name: "Delete" })).first().click({ timeout: 10_000 });
        await page.waitForTimeout(1500);
        log("  · Deleted the test chat");
      } catch {
        log("  · Couldn't delete the test chat (delete it by hand: its title starts with \"Smoke test\")");
      }
    }
    await browser.close();
  }
  log(ok ? `Smoke test passed${cost ? ` (cost ${cost})` : ""}.` : "Smoke test FAILED.");
  return { ok, steps, cost };
}

// npm run smoke
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (!process.env.SMOKE_EMAIL || !process.env.SMOKE_PASSWORD) {
    console.error("✗ Set SMOKE_EMAIL and SMOKE_PASSWORD first: npm run smoke:setup makes the test account and saves them in .env.local.");
    process.exit(1);
  }
  const result = await smoke({
    secondModel: secondModelFrom(process.env),
    baseUrl: process.env.SMOKE_URL || "http://localhost:3000",
    email: process.env.SMOKE_EMAIL,
    password: process.env.SMOKE_PASSWORD,
    headed: process.env.SMOKE_HEADED === "1",
  });
  process.exit(result.ok ? 0 : 1);
}
