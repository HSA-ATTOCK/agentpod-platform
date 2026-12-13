import assert from "node:assert/strict";
import { test } from "node:test";
import { RETENTION_CHOICES, retentionCutoff, retentionLabel } from "../../src/lib/baba/retention";

const NOW = Date.parse("2027-03-31T12:00:00Z");

test("keeping everything (null) never deletes", () => {
  assert.equal(retentionCutoff(null, NOW), null);
});

test("the cutoff is that many days before now", () => {
  assert.equal(retentionCutoff(30, NOW), "2027-03-01T12:00:00.000Z");
  assert.equal(retentionCutoff(365, NOW), "2026-03-31T12:00:00.000Z");
});

test("a value outside 30–3650 days (or not whole) is ignored: nothing is deleted", () => {
  assert.equal(retentionCutoff(7, NOW), null);
  assert.equal(retentionCutoff(0, NOW), null);
  assert.equal(retentionCutoff(5000, NOW), null);
  assert.equal(retentionCutoff(45.5, NOW), null);
});

test("the choices start with keep everything and are all valid", () => {
  assert.equal(RETENTION_CHOICES[0], null);
  for (const days of RETENTION_CHOICES.slice(1)) assert.notEqual(retentionCutoff(days, NOW), null);
});

test("labels read naturally", () => {
  assert.equal(retentionLabel(null), "Keep all chats");
  assert.equal(retentionLabel(30), "30 days");
  assert.equal(retentionLabel(365), "1 year");
  assert.equal(retentionLabel(730), "2 years");
});
