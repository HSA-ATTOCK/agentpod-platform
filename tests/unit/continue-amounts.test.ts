import assert from "node:assert/strict";
import { test } from "node:test";
import { continueChoices, pickContinueCents } from "../../src/lib/baba/continue-amounts";

test("Continue offers the chat's own cap, $5 and $10, smallest first, without repeats", () => {
  assert.deepEqual(continueChoices({ perChatCents: 100 }), [100, 500, 1000]);
  assert.deepEqual(continueChoices({ perChatCents: 500 }), [500, 1000]);
  assert.deepEqual(continueChoices({ perChatCents: 2500 }), [500, 1000, 2500]);
});

test("a per-task limit set by the platform owner caps what one Continue may add", () => {
  assert.deepEqual(continueChoices({ perChatCents: 100, planCapCents: 500 }), [100, 500]);
  assert.deepEqual(continueChoices({ perChatCents: 100, planCapCents: 300 }), [100]);
});

test("what's left of the monthly limit caps the choices, but the smallest is always offered", () => {
  assert.deepEqual(continueChoices({ perChatCents: 100, monthLeftCents: 700 }), [100, 500]);
  assert.deepEqual(continueChoices({ perChatCents: 100, monthLeftCents: 50 }), [100]);
});

test("only an offered amount is used; anything else falls back to the smallest", () => {
  const choices = [100, 500, 1000];
  assert.equal(pickContinueCents(500, choices), 500);
  assert.equal(pickContinueCents(undefined, choices), 100);
  assert.equal(pickContinueCents(99999, choices), 100);
  assert.equal(pickContinueCents("500", choices), 100);
  assert.equal(pickContinueCents(-5, choices), 100);
});
