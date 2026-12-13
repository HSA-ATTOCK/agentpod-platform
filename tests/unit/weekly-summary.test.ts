import assert from "node:assert/strict";
import { test } from "node:test";
import { minutesSaved, summarizeWeek, weekRange, type WeekTask } from "../../src/lib/briefing/weekly-summary";
import { noticeView, type Notice } from "../../src/lib/notices";

const task = (over: Partial<WeekTask>): WeekTask => ({ status: "succeeded", cost_cents: 100, workflow_id: null, request: "Do a thing", agents: ["Baba"], ...over });

test("weekRange: Monday to Monday in UTC, weeks back", () => {
  // Sunday 13 Dec 2026
  const now = new Date("2026-12-13T15:00:00Z");
  assert.deepEqual(weekRange(now, 0), { start: "2026-12-07", end: "2026-12-14" });
  assert.deepEqual(weekRange(now, 1), { start: "2026-11-30", end: "2026-12-07" });
  // Monday counts as the first day of its own week
  assert.deepEqual(weekRange(new Date("2026-12-14T00:00:00Z"), 1), { start: "2026-12-07", end: "2026-12-14" });
});

test("minutesSaved: biggest helper on a finished task, small for workflow runs, none for failures", () => {
  assert.equal(minutesSaved(task({ agents: ["Baba", "Website Builder", "Writer"] })), 120);
  assert.equal(minutesSaved(task({ agents: ["Baba", "Writer"] })), 30);
  assert.equal(minutesSaved(task({ agents: ["Baba", "Research Analyst"] })), 45);
  assert.equal(minutesSaved(task({ agents: ["Baba"] })), 15);
  assert.equal(minutesSaved(task({ agents: null })), 15);
  assert.equal(minutesSaved(task({ workflow_id: "w1", agents: ["Baba", "Writer"] })), 5);
  assert.equal(minutesSaved(task({ status: "failed", agents: ["Baba", "Website Builder"] })), 0);
  assert.equal(minutesSaved(task({ status: "running" })), 0);
});

test("summarizeWeek: tasks, time saved (an estimate), cost per task and busiest helpers", () => {
  const s = summarizeWeek({
    workspaceName: "Cafe",
    start: "2026-12-07",
    tasks: [
      task({ agents: ["Baba", "Website Builder"], cost_cents: 300, request: "Build the menu page" }),
      task({ agents: ["Baba", "Writer"], cost_cents: 50 }),
      task({ agents: ["Baba", "Writer"], cost_cents: 25 }),
      task({ status: "failed", cost_cents: 25, request: "Send the invoices" }),
    ],
    approvals: 2,
    filesMade: 3,
  });
  assert.equal(s.heading, "What Baba did in Cafe: week of 7 Dec 2026");
  assert.equal(s.finished, 3);
  assert.equal(s.minutes, 180);
  assert.equal(s.cents, 400);
  const text = s.text;
  assert.match(text, /4 tasks: 3 finished, 1 didn't finish\./);
  assert.match(text, /Time saved: about 3 hours \(an estimate/);
  assert.match(text, /Spent \$4\.00 in total: \$1\.00 per task on average, \$1\.33 per finished task\./);
  assert.match(text, /2 actions you approved\./);
  assert.match(text, /3 files made/);
  assert.match(text, /Writer: 2 tasks/);
  assert.doesNotMatch(text, /- Baba: /);
  assert.match(text, /\$3\.00: Build the menu page/);
  assert.match(text, /Didn't finish[\s\S]*Send the invoices/);
});

test("summarizeWeek: minutes under an hour and an empty week", () => {
  const short = summarizeWeek({ workspaceName: "W", start: "2026-12-07", tasks: [task({})], approvals: 0, filesMade: 0 });
  assert.match(short.text, /Time saved: about 15 minutes/);
  assert.match(short.text, /1 task: 1 finished\./);
  assert.doesNotMatch(short.text, /approved|files made|Didn't finish/);
  const mixed = summarizeWeek({ workspaceName: "W", start: "2026-12-07", tasks: [task({ agents: ["Baba", "Website Builder"] }), task({ agents: ["Baba", "Writer"] })], approvals: 0, filesMade: 0 });
  assert.match(mixed.text, /about 2 hours 30 minutes/);
  const empty = summarizeWeek({ workspaceName: "W", start: "2026-12-07", tasks: [], approvals: 0, filesMade: 0 });
  assert.equal(empty.text, "What Baba did in W: week of 7 Dec 2026\n\nNo tasks that week.");
  assert.equal(empty.minutes, 0);
});

test("weekly_summary notice: words and a one-tap prompt", () => {
  const n: Notice = { id: "weekly:2026-12-07", kind: "weekly_summary", keys: ["2026-12-07"], subject: "12 tasks", ref: "about 6 hours", at: "2026-12-14T00:00:00Z" };
  const view = noticeView(n, 1);
  assert.equal(view.title, "Last week: 12 tasks, about 6 hours saved. See what Baba did?");
  assert.equal(view.action.label, "See the summary");
  assert.match(view.action.prompt!, /weekly_summary/);
});
