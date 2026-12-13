import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTemplate, suggestTemplateTitle, TEMPLATE_PROMPT_MAX, TEMPLATE_TITLE_MAX } from "../../src/lib/templates";

test("the suggested name is the request's first line, cut at a word", () => {
  assert.equal(suggestTemplateTitle("Write a weekly newsletter for our café"), "Write a weekly newsletter for our café");
  assert.equal(suggestTemplateTitle("  Check the website\nand fix the broken links  "), "Check the website");
  const long = suggestTemplateTitle("Build a booking website for a dental practice in Leeds with prices, opening hours and a contact form");
  assert.ok(long.length <= 60, long);
  assert.ok(long.endsWith("…"));
  assert.ok(!/\s…$/.test(long));
});

test("Baba's automatic notes are left out of the suggested name", () => {
  assert.equal(suggestTemplateTitle("[Sent automatically by Baba's server] carry on"), "carry on");
});

test("a template needs a name and a request, within limits; spaces are trimmed", () => {
  assert.deepEqual(checkTemplate({ title: "  Newsletter ", prompt: " Write it " }), { ok: true, title: "Newsletter", prompt: "Write it" });
  assert.equal(checkTemplate({ title: "", prompt: "x" }).ok, false);
  assert.equal(checkTemplate({ title: "x", prompt: "   " }).ok, false);
  assert.equal(checkTemplate({ title: "x".repeat(TEMPLATE_TITLE_MAX + 1), prompt: "y" }).ok, false);
  assert.equal(checkTemplate({ title: "x", prompt: "y".repeat(TEMPLATE_PROMPT_MAX + 1) }).ok, false);
  assert.equal(checkTemplate({ title: 5, prompt: "y" }).ok, false);
});

test("a cut name doesn't end on a comma", () => {
  const t = suggestTemplateTitle("alpha, beta, gamma, delta, epsilon, zeta, eta, theta, iota, kappa, lambda, mu, nu");
  assert.match(t, /[a-z]…$/);
});
