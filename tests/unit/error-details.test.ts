import assert from "node:assert/strict";
import { test } from "node:test";
import { createThrottle, errorFingerprint, isBrowserNoise, redactText, redactUrl, trimStack } from "../../src/lib/monitoring/error-details";

test("hides secrets in addresses", () => {
  assert.equal(redactUrl("https://app.test/auth/callback?code=abc123&next=/ask"), "https://app.test/auth/callback?code=%5Bhidden%5D&next=%2Fask");
  assert.equal(redactUrl("/reset#access_token=eyJabc"), "/reset#[hidden]");
  assert.equal(redactUrl("/ask?c=123"), "/ask?c=123");
});

test("hides secrets in messages", () => {
  assert.equal(redactText("Stripe failed for sk_live_abcdefghijkl"), "Stripe failed for sk_live_[hidden]");
  assert.equal(redactText("Authorization: Bearer abcdefghijklmnop"), "Authorization: Bearer [hidden]");
  assert.equal(redactText('{"password":"hunter22"}'), '{"password":"[hidden]"}');
  assert.equal(redactText("Couldn't load the chat"), "Couldn't load the chat");
});

test("repeats of one error group together, different errors don't", () => {
  const a = errorFingerprint({ source: "server", message: "Task 1b2c3d4e-0000-4000-8000-000000000001 failed after 12s", route: "/api/baba" });
  const b = errorFingerprint({ source: "server", message: "Task 9f9f9f9f-1111-4111-8111-111111111111 failed after 40s", route: "/api/baba" });
  const c = errorFingerprint({ source: "server", message: "Couldn't save", route: "/api/baba" });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test("one email per error every 30 minutes, at most 30 an hour, with counts of what was held back", () => {
  let now = 0;
  const throttle = createThrottle({ now: () => now });
  assert.deepEqual(throttle.take("x"), { repeats: 0, dropped: 0 });
  assert.equal(throttle.take("x"), null);
  assert.equal(throttle.take("x"), null);
  now = 31 * 60_000;
  assert.deepEqual(throttle.take("x"), { repeats: 2, dropped: 0 });
  // 2 sent so far this hour, so 28 more fit
  for (let i = 0; i < 28; i++) assert.ok(throttle.take(`e${i}`));
  assert.equal(throttle.take("too-many"), null);
  now += 61 * 60_000;
  assert.deepEqual(throttle.take("later"), { repeats: 0, dropped: 1 });
});

test("ignores browser noise but not real errors", () => {
  assert.equal(isBrowserNoise("Script error."), true);
  assert.equal(isBrowserNoise("ResizeObserver loop completed with undelivered notifications."), true);
  assert.equal(isBrowserNoise("x is undefined", "at chrome-extension://abc/content.js:1:1"), true);
  assert.equal(isBrowserNoise("Cannot read properties of undefined (reading 'map')"), false);
});

test("long stack traces are shortened", () => {
  const stack = Array.from({ length: 100 }, (_, i) => `at line ${i}`).join("\n");
  const short = trimStack(stack, 40)!.split("\n");
  assert.equal(short.length, 41);
  assert.equal(short.at(-1), "… 60 more lines");
});

test("framework lines are left out of the stack trace", () => {
  const stack = "Error: boom\n    at GET (src/app/api/x/route.ts:2:9)\n    at AppRouteRouteModule.do (/app/node_modules/next/dist/server/a.js:1:1)\n    at AsyncLocalStorage.run (node:internal/async_local_storage/async_hooks:80:14)";
  assert.equal(trimStack(stack), "Error: boom\n    at GET (src/app/api/x/route.ts:2:9)\n(2 lines from Next.js and Node.js hidden)");
});
