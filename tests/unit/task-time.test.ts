import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranscript, taskOutcome } from "../../src/lib/baba/transcript";
import { formatDuration, formatFinishTime, taskTimeLabel } from "../../src/lib/task-time";

test("durations read naturally", () => {
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(8_400), "8s");
  assert.equal(formatDuration(192_000), "3m 12s");
  assert.equal(formatDuration(65_000), "1m 05s");
  assert.equal(formatDuration(3_840_000), "1h 04m");
  assert.equal(formatDuration(-500), "0s");
});

test("finish time shows the day only when it isn't today", () => {
  const now = new Date(2026, 11, 6, 15, 0).getTime();
  assert.equal(formatFinishTime(new Date(2026, 11, 6, 14, 31).getTime(), now, "en-US"), "2:31 PM");
  assert.equal(formatFinishTime(new Date(2026, 11, 5, 9, 5).getTime(), now, "en-US"), "Dec 5, 9:05 AM");
  assert.equal(formatFinishTime(new Date(2025, 0, 2, 9, 5).getTime(), now, "en-US"), "Jan 2, 2025, 9:05 AM");
});

test("labels and outcomes", () => {
  assert.equal(taskTimeLabel("done", 0, 192_000), "Completed in 3m 12s");
  assert.equal(taskTimeLabel("stopped", 0, 5_000), "Stopped by you after 5s");
  assert.equal(taskOutcome("end_turn", false), "done");
  assert.equal(taskOutcome("end_turn", true), "failed");
  assert.equal(taskOutcome("terminated", false), "failed");
  assert.equal(taskOutcome("budget_reached", false), "paused");
});

test("scheduled runs get one time line when they finish, none while waiting for an OK", () => {
  const t = createTranscript("c1", { id: "u", type: "user", text: "hi", attachments: [] });
  t.add({ type: "done", reason: "needs_approval" });
  assert.equal(t.items.filter((i) => i.type === "task_time").length, 0);
  t.add({ type: "done", reason: "end_turn" });
  t.add({ type: "done", reason: "end_turn" });
  const times = t.items.filter((i) => i.type === "task_time");
  assert.equal(times.length, 1);
  assert.equal(times[0].type === "task_time" && times[0].outcome, "done");
});

test("the end of a task carries Claude's own end time, for catching up later", async () => {
  const { createTranslator } = await import("../../src/lib/baba/translate");
  const translate = createTranslator();
  const result = translate({
    type: "session.status_idle",
    id: "e1",
    processed_at: "2026-12-06T09:30:00Z",
    stop_details: null,
    stop_reason: { type: "end_turn" },
  } as never);
  assert.deepEqual(result.finished, { type: "done", reason: "end_turn", at: Date.parse("2026-12-06T09:30:00Z") });
});
