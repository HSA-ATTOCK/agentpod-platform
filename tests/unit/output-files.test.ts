/**
 * Files an agent saves for download (src/lib/baba/output-files.ts). Claude lists a file saved in
 * /mnt/session/outputs/ a few seconds after the agent stops (4.3 s in the live test on 11 December,
 * longer than the app waited), so the app notes what the agent's own steps saved and keeps looking
 * until those files are listed.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createOutputTracker, outputTimings, pollOutputs, savedOutput } from "../../src/lib/baba/output-files";

test("savedOutput: the write and edit tools name the file they save in the outputs folder", () => {
  assert.equal(savedOutput("write", { file_path: "/mnt/session/outputs/smoke-mct4f23.txt" }), "smoke-mct4f23.txt");
  assert.equal(savedOutput("edit", { file_path: "/mnt/session/outputs/report.docx" }), "report.docx");
  // Elsewhere: nothing to download
  assert.equal(savedOutput("write", { file_path: "/workspace/notes.md" }), null);
  assert.equal(savedOutput("write", { file_path: "/mnt/session/outputs-old/x.txt" }), null);
  // In a folder inside outputs: saved, but its listed name isn't certain
  assert.equal(savedOutput("write", { file_path: "/mnt/session/outputs/site/index.html" }), true);
  // Reading isn't saving
  assert.equal(savedOutput("read", { file_path: "/mnt/session/outputs/a.txt" }), null);
  assert.equal(savedOutput("write", {}), null);
  assert.equal(savedOutput("write", null), null);
});

test("savedOutput: a command that saves into the outputs folder counts; one that only looks there doesn't", () => {
  assert.equal(savedOutput("bash", { command: "cd /workspace/site && zip -qr /mnt/session/outputs/bean-site.zip out" }), "bean-site.zip");
  assert.equal(savedOutput("bash", { command: "echo hello > /mnt/session/outputs/hello.txt" }), "hello.txt");
  assert.equal(savedOutput("bash", { command: "python3 - <<'EOF'\ndoc.save('/mnt/session/outputs/plan.docx')\nEOF" }), "plan.docx");
  // Saved there, but under a name the command doesn't spell out
  assert.equal(savedOutput("bash", { command: "cp out/*.png /mnt/session/outputs/" }), true);
  assert.equal(savedOutput("bash", { command: 'cp report.pdf "/mnt/session/outputs/$NAME"' }), true);
  // Only looking (the smoke test's own check after writing)
  assert.equal(savedOutput("bash", { command: "ls -l /mnt/session/outputs/smoke-mct4f23.txt && cat /mnt/session/outputs/smoke-mct4f23.txt" }), null);
  assert.equal(savedOutput("bash", { command: "unzip -l /mnt/session/outputs/site.zip | head; wc -c /mnt/session/outputs/a.txt" }), null);
  assert.equal(savedOutput("bash", { command: "npm run build" }), null);
});

test("the tracker is complete once every named file is listed, and once anything is when only a command saved there", () => {
  const named = createOutputTracker();
  assert.equal(named.expecting, false);
  assert.equal(named.complete(new Set()), true, "nothing saved: nothing to wait for");
  named.note({ type: "agent.tool_use", name: "write", input: { file_path: "/mnt/session/outputs/a.txt" } });
  named.note({ type: "agent.tool_use", name: "write", input: { file_path: "/mnt/session/outputs/b.txt" } });
  named.note({ type: "agent.message" });
  assert.equal(named.expecting, true);
  assert.equal(named.complete(new Set(["a.txt"])), false, "b.txt isn't listed yet");
  assert.equal(named.complete(new Set(["a.txt", "b.txt", "older.zip"])), true);

  const unnamed = createOutputTracker();
  unnamed.note({ type: "agent.tool_use", name: "bash", input: { command: "cp out/*.png /mnt/session/outputs/" } });
  assert.equal(unnamed.expecting, true);
  assert.equal(unnamed.complete(new Set()), false);
  assert.equal(unnamed.complete(new Set(["shot.png"])), true);
});

test("pollOutputs looks again until the list is complete, at least `tries` times, and gives up after `waitMs`", async () => {
  const saved = outputTimings.checkMs;
  outputTimings.checkMs = 1;
  try {
    // Listed on the fifth look (later than the three looks the app used to make)
    let looks = 0;
    const found = await pollOutputs(async () => (++looks >= 5 ? ["a.txt"] : []), (list) => list.includes("a.txt"), { tries: 3, waitMs: 5_000 });
    assert.deepEqual(found, ["a.txt"]);
    assert.equal(looks, 5);

    // Nothing expected: exactly `tries` looks, then it stops
    looks = 0;
    const none = await pollOutputs(async () => (looks++, [] as string[]), (list) => list.length > 0, { tries: 3, waitMs: 0 });
    assert.deepEqual(none, []);
    assert.equal(looks, 3);

    // Never listed: it stops once the wait is over, with what it has
    looks = 0;
    const started = Date.now();
    await pollOutputs(async () => (looks++, [] as string[]), () => false, { tries: 1, waitMs: 40 });
    assert.ok(Date.now() - started >= 40 && Date.now() - started < 2_000);
    assert.ok(looks >= 2);

    // Stopped from outside: no more looks
    const controller = new AbortController();
    looks = 0;
    controller.abort();
    await pollOutputs(async () => (looks++, [] as string[]), () => false, { tries: 5, waitMs: 5_000, signal: controller.signal });
    assert.equal(looks, 1);
  } finally {
    outputTimings.checkMs = saved;
  }
});

test("a custom agent's saved files are waited for too, before they're copied into Baba's chat (source check: the file needs the server)", () => {
  const source = readFileSync(join(process.cwd(), "src/lib/custom-agents/custom-agents.ts"), "utf8");
  // Its own steps are noted as they stream in...
  assert.match(source, /const outputs = createOutputTracker\(\)/);
  assert.match(source, /outputs\.note\(event/);
  // ...and the files are read through pollOutputs, waiting only when it saved some
  assert.match(source, /pollOutputs\(\s*\(\) => listSessionFiles\(session\.id\)/);
  assert.match(source, /waitMs: outputs\.expecting \? outputTimings\.waitMs : 0/);
  assert.doesNotMatch(source, /for \(const file of await listSessionFiles\(session\.id\)\)/, "no single quick look any more");
});

test("show_choices waits for the versions' files the same way, instead of telling Baba they weren't saved (source check)", () => {
  const source = readFileSync(join(process.cwd(), "src/lib/baba/custom-tools.ts"), "utf8");
  const body = source.slice(source.indexOf("async function showChoices"), source.indexOf("const missing = wanted.filter"));
  assert.match(body, /pollOutputs\(/);
  assert.match(body, /waitMs: wanted\.length \? outputTimings\.waitMs : 0/);
  assert.doesNotMatch(body, /attempt < 4/, "no fixed four looks (about 4.5 s, while 4.3 s was seen live)");
});
