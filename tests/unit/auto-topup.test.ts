import assert from "node:assert/strict";
import { test } from "node:test";
import { autoTopupCents } from "../../src/lib/baba/auto-topup";

test("off (no top-up allowance): never adds", () => {
  assert.equal(autoTopupCents({ allowanceCents: 0, usedCents: 0, stepCents: 100, monthLeftCents: null }), 0);
});

test("adds one step of the chat's cap while the allowance lasts", () => {
  assert.equal(autoTopupCents({ allowanceCents: 500, usedCents: 0, stepCents: 100, monthLeftCents: null }), 100);
  assert.equal(autoTopupCents({ allowanceCents: 500, usedCents: 400, stepCents: 100, monthLeftCents: null }), 100);
});

test("the last top-up is only what's left of the allowance; nothing once it's used up", () => {
  assert.equal(autoTopupCents({ allowanceCents: 500, usedCents: 450, stepCents: 100, monthLeftCents: null }), 50);
  assert.equal(autoTopupCents({ allowanceCents: 500, usedCents: 500, stepCents: 100, monthLeftCents: null }), 0);
  assert.equal(autoTopupCents({ allowanceCents: 500, usedCents: 900, stepCents: 100, monthLeftCents: null }), 0);
});

test("never more than what's left of the monthly limit", () => {
  assert.equal(autoTopupCents({ allowanceCents: 500, usedCents: 0, stepCents: 100, monthLeftCents: 30 }), 30);
  assert.equal(autoTopupCents({ allowanceCents: 500, usedCents: 0, stepCents: 100, monthLeftCents: 0 }), 0);
});

test("a big chat cap is limited by the allowance too", () => {
  assert.equal(autoTopupCents({ allowanceCents: 300, usedCents: 0, stepCents: 1000, monthLeftCents: null }), 300);
});
