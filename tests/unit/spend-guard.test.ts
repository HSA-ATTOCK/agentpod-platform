import { test } from "node:test";
import assert from "node:assert/strict";
import { GUARD_MIN_CENTS, guardLabel, parseGuardSetting, spendGuardCheck } from "../../src/lib/baba/spend-guard-core";

const now = Date.parse("2027-01-20T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const task = (minutes: number, cents: number) => ({ started_at: ago(minutes), cost_cents: cents });

test("automatic: a quiet workspace trips at the minimum ($10 in an hour)", () => {
  const below = spendGuardCheck({ tasks: [task(10, 400), task(50, 500)], now, resumedAt: null, setting: null });
  assert.equal(below.tripped, false);
  assert.equal(below.lastHourCents, 900);
  assert.equal(below.limitCents, GUARD_MIN_CENTS);
  const over = spendGuardCheck({ tasks: [task(10, 600), task(50, 500)], now, resumedAt: null, setting: null });
  assert.equal(over.tripped, true);
  assert.equal(over.lastHourCents, 1100);
});

test("automatic: a busy workspace gets five times its usual hour", () => {
  // $16.70 a day for the last week ≈ 70¢ an hour… make it $1 an hour: 167 hours × 100¢
  const history = Array.from({ length: 167 }, (_, i) => task(61 + i * 60, 100));
  const r = spendGuardCheck({ tasks: [...history, task(5, 4000)], now, resumedAt: null, setting: null });
  assert.equal(r.usualHourCents, 100);
  assert.equal(r.limitCents, GUARD_MIN_CENTS, "5 × $1 is under the minimum, so the minimum applies");
  const heavy = Array.from({ length: 167 }, (_, i) => task(61 + i * 60, 400));
  const r2 = spendGuardCheck({ tasks: [...heavy, task(5, 1900)], now, resumedAt: null, setting: null });
  assert.equal(r2.limitCents, 2000);
  assert.equal(r2.tripped, false);
  const r3 = spendGuardCheck({ tasks: [...heavy, task(5, 2000)], now, resumedAt: null, setting: null });
  assert.equal(r3.tripped, true);
});

test("tasks older than an hour don't count towards the hour", () => {
  const r = spendGuardCheck({ tasks: [task(61, 5000), task(30, 100)], now, resumedAt: null, setting: null });
  assert.equal(r.lastHourCents, 100);
  assert.equal(r.tripped, false);
});

test("after Resume only spending since then counts", () => {
  const r = spendGuardCheck({ tasks: [task(40, 1500), task(10, 200)], now, resumedAt: ago(20), setting: null });
  assert.equal(r.lastHourCents, 200);
  assert.equal(r.tripped, false);
});

test("a fixed hourly limit replaces the automatic one; 0 turns the guard off", () => {
  const fixed = spendGuardCheck({ tasks: [task(10, 300)], now, resumedAt: null, setting: 2.5 });
  assert.equal(fixed.limitCents, 250);
  assert.equal(fixed.tripped, true);
  const off = spendGuardCheck({ tasks: [task(10, 999_999)], now, resumedAt: null, setting: 0 });
  assert.equal(off.tripped, false);
  assert.equal(off.limitCents, null);
});

test("settings: automatic, off, or dollars an hour between $1 and $10,000", () => {
  assert.deepEqual(parseGuardSetting(null), { ok: true, value: null });
  assert.deepEqual(parseGuardSetting(0), { ok: true, value: 0 });
  assert.deepEqual(parseGuardSetting(12.345), { ok: true, value: 12.35 });
  assert.equal(parseGuardSetting(0.5).ok, false);
  assert.equal(parseGuardSetting(10_001).ok, false);
  assert.equal(parseGuardSetting("5").ok, false);
  assert.equal(parseGuardSetting(Number.NaN).ok, false);
  assert.match(guardLabel(null), /Automatic/);
  assert.match(guardLabel(0), /Off/);
  assert.match(guardLabel(25), /\$25\.00 an hour/);
});
