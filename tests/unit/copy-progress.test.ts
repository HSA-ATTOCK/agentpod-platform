import assert from "node:assert/strict";
import { test } from "node:test";
import { copyProgressView, progressGate } from "../../src/lib/site-import/copy-progress";
import type { CopyProgress } from "../../src/types/chat";

const T0 = 1_800_000_000_000;
const base: CopyProgress = { phase: "pages", site: "example.com", pages: 0, maxPages: 20, files: 0, filesTotal: 0, startedAt: T0, updatedAt: T0 };

test("copy progress: pages fill the first 70%, files the next 25%, then packing and done", () => {
  assert.equal(copyProgressView({ ...base }, T0).percent, 0);
  assert.equal(copyProgressView({ ...base, pages: 10 }, T0).percent, 35);
  assert.equal(copyProgressView({ ...base, pages: 20 }, T0).percent, 70);
  assert.equal(copyProgressView({ ...base, pages: 25 }, T0).percent, 70, "never past its share");
  assert.equal(copyProgressView({ ...base, phase: "files", pages: 5, files: 0, filesTotal: 0 }, T0).percent, 70);
  assert.equal(copyProgressView({ ...base, phase: "files", pages: 5, files: 50, filesTotal: 100 }, T0).percent, 83);
  assert.equal(copyProgressView({ ...base, phase: "packing", pages: 5 }, T0).percent, 97);
  assert.equal(copyProgressView({ ...base, phase: "done", pages: 5 }, T0).percent, 100);
  assert.equal(copyProgressView({ ...base, phase: "failed", pages: 3 }, T0).percent, null, "no bar for a failed copy");
});

test("copy progress: says what's happening in plain words, with the time taken", () => {
  const working = copyProgressView({ ...base, pages: 3, current: "/about", updatedAt: T0 + 75_000 }, T0 + 75_000);
  assert.equal(working.badge.label, "Copying pages");
  assert.equal(working.finished, false);
  assert.match(working.lines.join("\n"), /3 of up to 20 pages/);
  assert.match(working.lines.join("\n"), /Now: \/about/);
  assert.equal(working.elapsed, "1:15");

  const files = copyProgressView({ ...base, phase: "files", pages: 8, files: 40, filesTotal: 120 }, T0);
  assert.equal(files.badge.label, "Copying styles, fonts and pictures");
  assert.match(files.lines.join("\n"), /40 of 120 files/);

  const done = copyProgressView({ ...base, phase: "done", pages: 8, files: 118, filesTotal: 120, missing: 2, updatedAt: T0 + 200_000 }, T0 + 999_000);
  assert.equal(done.badge.tone, "success");
  assert.equal(done.finished, true);
  assert.equal(done.elapsed, "3:20", "a finished copy shows how long it took, not time since");
  assert.match(done.lines.join("\n"), /8 pages, 118 files/);
  assert.match(done.lines.join("\n"), /2 files couldn't be copied/);

  const failed = copyProgressView({ ...base, phase: "failed", message: "The website didn't open (status 404)." }, T0);
  assert.equal(failed.badge.tone, "danger");
  assert.equal(failed.finished, true);
  assert.match(failed.lines.join("\n"), /didn't open/);
});

test("copy progress: one page copied reads naturally", () => {
  assert.match(copyProgressView({ ...base, maxPages: 1, pages: 1 }, T0).lines.join("\n"), /1 of up to 1 page\b/);
  assert.match(copyProgressView({ ...base, phase: "done", pages: 1, files: 1, filesTotal: 1 }, T0).lines.join("\n"), /1 page, 1 file\b/);
});

test("copy progress: an unfinished copy with no news for 3 minutes says so", () => {
  const view = copyProgressView({ ...base, pages: 2, updatedAt: T0 }, T0 + 3 * 60_000 + 1);
  assert.equal(view.badge.label, "No update");
  assert.equal(view.badge.tone, "warning");
  assert.equal(copyProgressView({ ...base, phase: "done", updatedAt: T0 }, T0 + 60 * 60_000).badge.label, "Copied", "finished ones never go stale");
});

test("progress gate: sends phase changes at once, otherwise at most once a second", () => {
  const gate = progressGate(1000);
  assert.equal(gate("pages", 0), true);
  assert.equal(gate("pages", 400), false);
  assert.equal(gate("pages", 1000), true);
  assert.equal(gate("pages", 1500), false);
  assert.equal(gate("files", 1600), true, "a new phase always shows");
  assert.equal(gate("files", 1700), false);
  assert.equal(gate("done", 1701), true);
});

test("website copy: a copy that can't start still ends the card as failed, with the reason", async () => {
  const { replicateWebsite } = await import("../../src/lib/site-import/replica");
  const seen: CopyProgress[] = [];
  const ctx = { workspace: { id: "ws-copy-test" }, user: { id: "u", email: "e2e-u@baba.test" } } as unknown as Parameters<typeof replicateWebsite>[0];
  const result = await replicateWebsite(ctx, { sessionId: "sesn_x" }, { url: "http://127.0.0.1/shop" }, (p) => seen.push(p));
  assert.equal(result.isError, true);
  const last = seen.at(-1);
  assert.ok(last, "the card got an update");
  assert.equal(last.phase, "failed");
  assert.equal(last.site, "127.0.0.1");
  assert.ok(last.message && result.text.startsWith(last.message), "the card shows the same reason as Baba's answer");
  assert.ok(last.startedAt <= last.updatedAt);
  assert.equal(copyProgressView(last, last.updatedAt).percent, null);
});
