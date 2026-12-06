import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionTitle } from "../../src/lib/baba/session-title";

const forbidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

test("multi-line messages become a one-line title", () => {
  const t = sessionTitle("Build a website for my coffee shop. Here are the details:\n\nBusiness name: Bean & Brew Café\r\n\tTagline: Fresh coffee");
  assert.equal(t, "Build a website for my coffee shop. Here are the details: Business name: Bean &");
  assert.ok(!forbidden.test(t));
  assert.ok(Array.from(t).length <= 80);
});

test("invisible characters are removed", () => {
  const t = sessionTitle("Hello​ world‮ again\u0000");
  assert.ok(!forbidden.test(t));
  assert.equal(t, "Hello world again");
});

test("emoji aren't split and empty text gets a fallback", () => {
  const t = sessionTitle("☕".repeat(100), 80);
  assert.equal(Array.from(t).length, 80);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(t));
  assert.equal(sessionTitle("\n\t ​"), "Task");
  assert.equal(sessionTitle("Agent: \n", 80, "x"), "Agent:");
});
