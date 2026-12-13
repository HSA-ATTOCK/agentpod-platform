import assert from "node:assert/strict";
import { test } from "node:test";
import { capLeftCents, capWarning } from "../../src/lib/cap-warning";

const est = (cents: number, high: number) => ({ cents, range: { cents: [Math.round(cents / 2), high] as [number, number] } });

test("plenty left: no warning", () => {
  assert.equal(capWarning(est(80, 150), 500), null);
});

test("the usual cost is more than what's left: it will probably pause", () => {
  const w = capWarning(est(300, 600), 100);
  assert.equal(w?.level, "likely");
  assert.match(w!.text, /\$3\.00/);
  assert.match(w!.text, /\$1\.00 left/);
  assert.match(w!.text, /pause/);
});

test("only the top of the range is more than what's left: it might pause", () => {
  const w = capWarning(est(80, 200), 120);
  assert.equal(w?.level, "maybe");
  assert.match(w!.text, /might/);
});

test("no cap known (or a guess of a few cents): no warning", () => {
  assert.equal(capWarning(est(300, 600), null), null);
  assert.equal(capWarning(est(2, 4), 1), null);
});

test("nothing left at all reads as already at the cap", () => {
  const w = capWarning(est(100, 200), 0);
  assert.equal(w?.level, "likely");
  assert.match(w!.text, /already at/i);
});

test("what's left: the chat's own cap minus its cost, or a new chat's cap", () => {
  assert.equal(capLeftCents({ cost: { cents: 380, capCents: 500 } }, 100), 120);
  assert.equal(capLeftCents({ cost: { cents: 520, capCents: 500 } }, 100), 0);
  assert.equal(capLeftCents(null, 100), 100);
  assert.equal(capLeftCents({ cost: { cents: 50, capCents: null } }, 100), 50);
  assert.equal(capLeftCents({}, 100), 100);
  assert.equal(capLeftCents(null, undefined), null);
});

test("a cheaper model is suggested when there is one", () => {
  assert.match(capWarning(est(300, 600), 100, "Haiku 5.5")!.text, /Haiku 5\.5.*costs much less/);
  assert.match(capWarning(est(80, 200), 120, "Haiku 5.5")!.text, /Haiku 5\.5/);
  assert.doesNotMatch(capWarning(est(300, 600), 100)!.text, /Haiku/);
});
