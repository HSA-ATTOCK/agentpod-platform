import assert from "node:assert/strict";
import { test } from "node:test";

type Pick = { model: string; effort: string };
const load = async () => (await import("../../tests/smoke/smoke.mjs")) as unknown as { secondModelFrom: (env: Record<string, string | undefined>) => Pick };

test("smoke: the part-way model switch is Sonnet 5.5 · Low unless SMOKE_SECOND_MODEL says otherwise", async () => {
  const { secondModelFrom } = await load();
  assert.deepEqual(secondModelFrom({}), { model: "Sonnet 5.5", effort: "Low" });
  // Testing on the cheapest model only: switch effort instead of model
  assert.deepEqual(secondModelFrom({ SMOKE_SECOND_MODEL: "Haiku 5.5 · Medium" }), { model: "Haiku 5.5", effort: "Medium" });
  assert.deepEqual(secondModelFrom({ SMOKE_SECOND_MODEL: " Opus 5.5·High " }), { model: "Opus 5.5", effort: "High" });
});

test("smoke: a second model that isn't in the picker, or is the same as the first, is refused before anything runs", async () => {
  const { secondModelFrom } = await load();
  for (const bad of ["GPT 5 · Low", "Haiku 5.5 · Max", "Haiku 5.5", "Haiku 5.5 · Low"]) {
    assert.throws(() => secondModelFrom({ SMOKE_SECOND_MODEL: bad }), /SMOKE_SECOND_MODEL/, bad);
  }
});

test("smoke: a timed-out step says what it was waiting for (Playwright's call log), not only 'Timeout exceeded'", async () => {
  const { stepFailure } = (await import("../../tests/smoke/smoke.mjs")) as unknown as { stepFailure: (error: unknown) => string };
  // Live run 2 failed with only the first line: the card's wait and the Stop button's wait read the same
  const timeout = new Error(
    [
      "locator.waitFor: Timeout 300000ms exceeded.",
      "Call log:",
      "  - waiting for getByRole('button', { name: 'Stop', exact: true }) to be detached",
      "    599 × locator resolved to visible <button type=\"button\" aria-label=\"Stop\">…</button>",
    ].join("\n"),
  );
  assert.equal(stepFailure(timeout), "locator.waitFor: Timeout 300000ms exceeded. (waiting for getByRole('button', { name: 'Stop', exact: true }) to be detached; it was still there)");
  // Never found at all: says so
  const missing = new Error("locator.waitFor: Timeout 5000ms exceeded.\nCall log:\n  - waiting for getByRole('region', { name: /^Approval request/ }).filter({ hasText: 'abc' }).first() to be visible\n");
  assert.equal(stepFailure(missing), "locator.waitFor: Timeout 5000ms exceeded. (waiting for getByRole('region', { name: /^Approval request/ }).filter({ hasText: 'abc' }).first() to be visible)");
  // The app's own messages stay as they are
  assert.equal(stepFailure(new Error("the download answered 500")), "the download answered 500");
  assert.equal(stepFailure("plain"), "plain");
});
