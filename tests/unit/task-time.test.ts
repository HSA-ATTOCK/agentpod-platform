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

test("a task only offers the files it made, newest version of each name", async () => {
  const { newFilesSince } = await import("../../src/lib/baba/stream-turn");
  const t = Date.parse("2026-12-06T15:00:00Z");
  const at = (min: number) => new Date(t + min * 60_000).toISOString();
  const newestFirst = [
    { filename: "cafe-home.png", created_at: at(3) },
    { filename: "cafe-site.zip", created_at: at(2) },
    { filename: "cafe-site.zip", created_at: at(1) }, // same name saved twice in this task
    { filename: "cafe-site.zip", created_at: at(-30) }, // an earlier task's version
    { filename: "cafe-source.zip", created_at: at(-30) },
  ];
  assert.deepEqual(newFilesSince(newestFirst, t).map((f) => `${f.filename}@${f.created_at}`), [`cafe-site.zip@${at(2)}`, `cafe-home.png@${at(3)}`]);
  assert.deepEqual(newFilesSince(newestFirst.slice(3), t), []);
});

test("a file Baba names in its reply is offered even if it was made earlier", async () => {
  const { filesToOffer } = await import("../../src/lib/baba/stream-turn");
  const t = Date.parse("2026-12-06T16:00:00Z");
  const old = new Date(t - 3_600_000).toISOString();
  const files = [
    { filename: "bean-and-brew-home.png", created_at: old },
    { filename: "bean-and-brew-cafe-site.zip", created_at: old },
    { filename: "home.png", created_at: old },
  ];
  const reply = "Here's the home page. The file is also saved as **bean-and-brew-home.png** in your outputs folder.";
  assert.deepEqual(filesToOffer(files, t, reply).map((f) => f.filename), ["bean-and-brew-home.png"]);
  assert.deepEqual(filesToOffer(files, t, "Nothing to share."), []);
  assert.deepEqual(filesToOffer(files, t, "Saved /mnt/session/outputs/home.png.").map((f) => f.filename), ["home.png"]);
});

test("task times never mix this computer's clock with the server's", async () => {
  const { taskTimes } = await import("../../src/lib/task-time");
  // The computer's clock is 60 s fast; the task really took 70 s
  const server = { start: 1_000_000, end: 1_070_000 };
  const local = { start: 1_060_000, end: 1_130_000 };
  assert.deepEqual(taskTimes(local, server), { start: 1_000_000, end: 1_070_000 });
  assert.deepEqual(taskTimes(local, { end: 1_070_000 }), local); // only half known: use the computer's for both
  assert.deepEqual(taskTimes({ start: 5, end: 3 }, {}), { start: 5, end: 5 });
});
