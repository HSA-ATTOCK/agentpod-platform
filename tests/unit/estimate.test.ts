import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateBasis, estimateSentence, estimateTask, formatCents, formatMinutes, kindOf, likeness, MIN_SIMILAR, TYPICAL, type PastTask } from "../../src/lib/estimate";

test("kindOf sorts requests into kinds", () => {
  assert.equal(kindOf("Build a website for my café"), "website");
  assert.equal(kindOf("Make 3 homepage ideas"), "website");
  assert.equal(kindOf("Make an iOS app for bookings with Expo"), "app");
  assert.equal(kindOf("Analyse my sales spreadsheet"), "data");
  assert.equal(kindOf("Write a business plan"), "document");
  assert.equal(kindOf("Research my top competitors"), "research");
  assert.equal(kindOf("Draft a reply to Sam's email"), "outreach");
  assert.equal(kindOf("What's the capital of Peru?"), "quick");
});

test("likeness: shared long words over all words", () => {
  assert.equal(likeness("build website bakery", "build website bakery"), 1);
  assert.equal(likeness("build website", "research competitors"), 0);
  assert.equal(likeness("", "anything"), 0);
  const some = likeness("build a website for my bakery", "build a website for my florist");
  assert.ok(some > 0 && some < 1);
});

test("estimateTask: nothing for very short text", () => {
  assert.equal(estimateTask("hi", []), null);
  assert.equal(estimateTask("   short  ", []), null);
});

test("estimateTask: typical figures without enough history", () => {
  const e = estimateTask("Build a website for my bakery", [])!;
  assert.equal(e.kind, "website");
  assert.equal(e.basis, "typical");
  assert.equal(e.count, 0);
  assert.deepEqual(e.range.cents, TYPICAL.website.cents);
  assert.equal(e.cents, (TYPICAL.website.cents[0] + TYPICAL.website.cents[1]) / 2);
  assert.equal(e.big, true);
  assert.equal(estimateTask("What's the capital of Peru?", [])!.big, false);
});

test("estimateTask: uses this workspace's similar past tasks", () => {
  const history: PastTask[] = [
    { request: "Build a website for my bakery", cents: 400, ms: 20 * 60_000 },
    { request: "Build a website for my florist", cents: 600, ms: 30 * 60_000 },
    { request: "Build a website for my gym", cents: 500, ms: 25 * 60_000 },
    { request: "Research competitors", cents: 90, ms: 5 * 60_000 }, // another kind: ignored
  ];
  const e = estimateTask("Build a website for my café", history)!;
  assert.equal(e.basis, "similar");
  assert.equal(e.count, 3);
  assert.equal(e.cents, 500);
  assert.equal(e.minutes, 25);
  assert.deepEqual(e.range.cents, [450, 550]);
  assert.ok(MIN_SIMILAR <= 3);
  // Too few of the same kind: typical again
  assert.equal(estimateTask("Research the market for vegan snacks", history)!.basis, "typical");
});

test("formatting: minutes, cents and the sentence", () => {
  assert.equal(formatMinutes(0.5), "about 30 seconds");
  assert.equal(formatMinutes(1), "about 1 minute");
  assert.equal(formatMinutes(4.2), "about 4 minutes");
  assert.equal(formatMinutes(70), "about 1 hour 10 minutes");
  assert.equal(formatCents(3), "under $0.05");
  assert.equal(formatCents(80), "$0.80");
  assert.equal(formatCents(1240), "$12");
  const e = { kind: "research", minutes: 4, cents: 80, range: { minutes: [3, 5], cents: [60, 100] }, basis: "similar", count: 6, big: false } as const;
  assert.equal(estimateSentence({ ...e, range: { minutes: [3, 5], cents: [60, 100] } }), "About 4 minutes, about $0.80");
  assert.equal(estimateBasis({ ...e, range: { minutes: [3, 5], cents: [60, 100] } }), "from 6 similar tasks here");
  assert.equal(estimateBasis({ ...e, basis: "typical", kind: "website", range: { minutes: [3, 5], cents: [60, 100] } }), "a rough guess for a website");
});
