import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runSteps, selfTestSite, summarizeSelfTest, type SelfTestResult } from "../../src/lib/platform/self-test-core";

test("each step's result, in order, with how long it took", async () => {
  let clock = 1000;
  const results = await runSteps(
    [
      { name: "One", run: async () => ((clock += 40), { ok: true, detail: "fine" }) },
      { name: "Two", run: async () => ((clock += 5), { ok: false, detail: "broken" }) },
      { name: "Three", run: async () => ({ ok: null, detail: "not set up" }) },
    ],
    { timeoutMs: 1000, now: () => clock },
  );
  assert.deepEqual(results, [
    { name: "One", ok: true, detail: "fine", ms: 40 },
    { name: "Two", ok: false, detail: "broken", ms: 5 },
    { name: "Three", ok: null, detail: "not set up", ms: 0 },
  ]);
});

test("a step that throws fails with its message, and the next steps still run", async () => {
  const results = await runSteps(
    [
      {
        name: "Throws",
        run: async () => {
          throw new Error("connection refused");
        },
      },
      { name: "After", run: async () => ({ ok: true, detail: "ran" }) },
    ],
    { timeoutMs: 1000 },
  );
  assert.equal(results[0].ok, false);
  assert.match(results[0].detail, /connection refused/);
  assert.equal(results[1].ok, true);
});

test("a step that takes too long fails as timed out", async () => {
  const started = Date.now();
  const results = await runSteps([{ name: "Slow", run: () => new Promise(() => {}) }], { timeoutMs: 20 });
  assert.ok(Date.now() - started < 1000, "gave up at the time limit");
  assert.equal(results[0].ok, false);
  assert.match(results[0].detail, /didn't finish within 1 second|timed out/i);
});

test("summary: all passed, some failed, skipped ones don't count as failures", () => {
  const pass: SelfTestResult = { name: "A", ok: true, detail: "", ms: 1 };
  const skip: SelfTestResult = { name: "B", ok: null, detail: "", ms: 0 };
  const fail: SelfTestResult = { name: "C", ok: false, detail: "", ms: 1 };
  assert.deepEqual(summarizeSelfTest([pass, skip]), { ok: true, failed: [], text: "All 1 check passed (1 not set up)." });
  assert.deepEqual(summarizeSelfTest([pass, pass]), { ok: true, failed: [], text: "All 2 checks passed." });
  const s = summarizeSelfTest([pass, fail, skip]);
  assert.equal(s.ok, false);
  assert.deepEqual(s.failed, ["C"]);
  assert.equal(s.text, "1 of 2 checks failed: C.");
});

test("the test website: a home page linking to a contact form that goes to a thank-you page", () => {
  const files = selfTestSite();
  assert.deepEqual(
    files.map((f) => f.path),
    ["index.html", "contact.html", "thank-you.html"],
  );
  const home = files[0].html;
  const contact = files[1].html;
  assert.match(home, /href="contact\.html"/);
  // Uses the placeholder the preview fills in, so serving it is tested too
  assert.match(contact, /<form method="post" action="__BABA_FORM_ENDPOINT__">/);
  assert.match(contact, /name="_next" value="thank-you\.html"/);
  assert.match(contact, /name="_gotcha"/);
  for (const f of files) {
    assert.match(f.html, /^<!doctype html>/i);
    assert.match(f.html, /<meta name="viewport"/);
    assert.match(f.html, /noindex/);
  }
});

test("the admin route is for platform admins only and runs the self-test", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/admin/self-test/route.ts"), "utf8");
  assert.match(route, /const gate = await adminGate\(\);\n  if \(!gate\.ok\) return gate\.response;/);
  assert.match(route, /runSelfTest\(gate\.ctx\)/);
});

test("the self-test always deletes its test website, even when a step fails", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/platform/self-test.ts"), "utf8");
  assert.match(src, /\} finally \{\n\s+await removeTestSite\(/);
});
