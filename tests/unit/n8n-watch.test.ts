import assert from "node:assert/strict";
import { test } from "node:test";
import { failedWorkflows, failureReason, failuresSection, latestRealRun } from "../../src/lib/integrations/n8n-watch";
import { noticeView } from "../../src/lib/notices";

const NOW = Date.parse("2027-01-10T09:00:00Z");
const run = (id: string, workflowId: string, status: string, at: string) => ({ id, workflowId, status, startedAt: at });

test("failed workflows: only switched-on ones whose latest run failed, newest first, with every recent failure", () => {
  const errors = [
    run("4", "e", "crashed", "2027-01-10T06:00:00Z"),
    run("8", "a", "error", "2027-01-09T08:00:00Z"),
    run("11", "a", "success", "2027-01-09T09:00:00Z"), // not a failure, even if it turns up in the list
    run("9", "a", "error", "2027-01-10T08:00:00Z"),
    run("7", "b", "error", "2027-01-09T07:00:00Z"), // b ran fine afterwards
    run("6", "c", "error", "2027-01-10T07:30:00Z"), // c is switched off
    run("5", "d", "error", "2027-01-01T07:00:00Z"), // too old
  ];
  const latest = new Map([
    ["a", run("9", "a", "error", "2027-01-10T08:00:00Z")],
    ["b", run("10", "b", "success", "2027-01-10T08:30:00Z")],
    ["c", run("6", "c", "error", "2027-01-10T07:30:00Z")],
    ["d", run("5", "d", "error", "2027-01-01T07:00:00Z")],
    ["e", run("4", "e", "crashed", "2027-01-10T06:00:00Z")],
  ]);
  const workflows = [
    { id: "a", name: "Leads to Slack", active: true },
    { id: "b", name: "Invoices", active: true },
    { id: "c", name: "Old one", active: false },
    { id: "d", name: "Weekly", active: true },
    { id: "e", name: "Orders", activeVersionId: "v1" },
  ];
  const found = failedWorkflows(errors, latest, workflows, NOW - 3 * 86_400_000);
  assert.deepEqual(
    found.map((f) => [f.workflowId, f.name, f.failedRunIds.join(","), f.lastFailedAt]),
    [
      ["a", "Leads to Slack", "9,8", "2027-01-10T08:00:00Z"],
      ["e", "Orders", "4", "2027-01-10T06:00:00Z"],
    ],
  );
  // A workflow the list doesn't know (deleted) is left out; a missing latest run uses the newest failure
  assert.deepEqual(failedWorkflows([run("1", "zz", "error", "2027-01-10T08:00:00Z")], new Map(), workflows, 0), []);
  assert.equal(failedWorkflows([run("1", "a", "error", "2027-01-10T08:00:00Z")], new Map(), workflows, 0).length, 1);
  // Test runs (mode "manual") aren't the automation failing by itself
  assert.deepEqual(failedWorkflows([{ ...run("1", "a", "error", "2027-01-10T08:00:00Z"), mode: "manual" }], new Map(), workflows, 0), []);
});

test("the latest real run is the newest one that isn't a test", () => {
  assert.equal(latestRealRun([{ id: "3", mode: "manual", status: "success" }, { id: "2", mode: "trigger", status: "error" }])?.id, "2");
  assert.equal(latestRealRun([{ id: "3", mode: "manual" }]), undefined);
  assert.equal(latestRealRun([]), undefined);
});

test("failure reason: the step that failed and n8n's message, kept short", () => {
  const execution = {
    id: "9",
    status: "error",
    data: {
      resultData: {
        runData: {
          Webhook: [{ executionStatus: "success", data: { main: [[{ json: {} }]] } }],
          "Tell sales": [{ executionStatus: "error", error: { message: "channel_not_found", description: "x".repeat(400) } }],
        },
        error: { message: "channel_not_found" },
      },
    },
  };
  const reason = failureReason(execution);
  assert.match(reason, /^"Tell sales": channel_not_found/);
  assert.ok(reason.length <= 160);
  // Only a workflow-level error
  assert.equal(failureReason({ id: "1", data: { resultData: { runData: {}, error: { message: "Workflow could not be started" } } } }), "Workflow could not be started");
  assert.equal(failureReason({ id: "1", status: "crashed" }), "");
  // A step marked failed without a message
  assert.equal(failureReason({ id: "1", data: { resultData: { runData: { Sheet: [{ executionStatus: "error" }] } } } }), '"Sheet": failed');
});

test("briefing section: one line per failed workflow, at most five, with a nudge to ask Baba", () => {
  assert.equal(failuresSection([]), null);
  const one = failuresSection([{ workflowId: "a", name: "Leads to Slack", failedRunIds: ["9", "8"], lastFailedAt: "2027-01-10T08:00:00Z", reason: '"Tell sales": channel_not_found' }]);
  assert.equal(one?.title, "n8n automations");
  assert.deepEqual(one?.lines, [
    "1 switched-on workflow failed in the last 24 hours:",
    'Leads to Slack: failed 2 times. Last: "Tell sales": channel_not_found',
    "Ask Baba \"fix my n8n workflow\": it reads the failed run, explains it and shows a fix for your OK.",
  ]);
  const many = failuresSection(Array.from({ length: 7 }, (_, i) => ({ workflowId: String(i), name: `W${i}`, failedRunIds: ["1"], lastFailedAt: "2027-01-10T08:00:00Z", reason: "" })));
  assert.equal(many?.lines[0], "7 switched-on workflows failed in the last 24 hours (first 5 below):");
  assert.equal(many?.lines.length, 7);
  assert.equal(many?.lines[1], "W0: failed once.");
});

test("the notice offers to fix the workflow, naming it and its id", () => {
  const view = noticeView({ id: "n8n_failed:a", kind: "n8n_failed", keys: ["9", "8"], subject: "Leads to Slack", ref: "a", at: "2027-01-10T08:00:00Z" }, 2);
  assert.equal(view.title, 'Your n8n workflow "Leads to Slack" failed 2 times. Fix it?');
  assert.equal(view.action.label, "Fix it");
  assert.match(view.action.prompt!, /workflow_id a/);
  assert.match(view.action.prompt!, /plain English/);
  assert.match(view.action.prompt!, /wait for my OK/);
  assert.equal(noticeView({ id: "n8n_failed:a", kind: "n8n_failed", keys: ["9"], subject: "X", ref: "a", at: "" }, 1).title, 'Your n8n workflow "X" failed. Fix it?');
});
