import assert from "node:assert/strict";
import { test } from "node:test";
import { currentActivity, kindOf, splitLabel } from "../../src/lib/chat-activity";
import type { ChatItem } from "../../src/types/chat";

const user = (id: string): ChatItem => ({ id, type: "user", text: "hi" }) as ChatItem;
const progress = (id: string, steps: { label: string; status: "done" | "running" | "pending" | "failed" }[], title = "Working on it"): ChatItem => ({
  id,
  type: "progress",
  title,
  steps: steps.map((s, i) => ({ id: `${id}-${i}`, ...s })),
});

test("splitLabel: the first word is the verb, the rest is what it's working on", () => {
  assert.deepEqual(splitLabel("Writing post.txt"), { verb: "Writing", rest: "post.txt", kind: "making" });
  assert.deepEqual(splitLabel("  Reading   example.com "), { verb: "Reading", rest: "example.com", kind: "looking" });
  assert.deepEqual(splitLabel("Thinking"), { verb: "Thinking", rest: "", kind: "thinking" });
  assert.deepEqual(splitLabel(""), { verb: "Thinking", rest: "", kind: "thinking" });
});

test("splitLabel: a specialist's sub-task leads with the specialist's name", () => {
  assert.deepEqual(splitLabel("Website Builder is working on a sub-task"), { verb: "Website Builder", rest: "is on a sub-task", kind: "team" });
});

test("kindOf: each kind of step gets its own animation", () => {
  for (const v of ["Writing", "Editing", "Building", "Preparing", "Organising", "Saving"]) assert.equal(kindOf(v), "making", v);
  for (const v of ["Searching", "Reading", "Looking", "Checking", "Testing"]) assert.equal(kindOf(v), "looking", v);
  // Running code, installing, starting a server, using a connected app: and anything else
  for (const v of ["Running", "Installing", "Starting", "Using", "Sending", "Putting", "Whatever"]) assert.equal(kindOf(v), "running", v);
  assert.equal(kindOf("Thinking"), "thinking");
  assert.equal(kindOf("Waiting"), "waiting");
});

test("currentActivity: shows the running step of the current task", () => {
  const items = [user("u1"), progress("p1", [
    { label: "Searching the web", status: "done" },
    { label: "Writing post.txt", status: "running" },
  ])];
  assert.deepEqual(currentActivity(items), { verb: "Writing", rest: "post.txt", kind: "making" });
});

test("currentActivity: thinking when nothing has started, or between steps", () => {
  const thinking = { verb: "Thinking", rest: "", kind: "thinking" };
  assert.deepEqual(currentActivity([user("u1")]), thinking);
  assert.deepEqual(currentActivity([user("u1"), progress("p1", [{ label: "Searching the web", status: "done" }])]), thinking);
});

test("currentActivity: a running step from an earlier turn doesn't count", () => {
  const items = [user("u1"), progress("p1", [{ label: "Writing old.txt", status: "running" }]), user("u2")];
  assert.equal(currentActivity(items).kind, "thinking");
});

test("currentActivity: waiting for an approval says so", () => {
  const items = [user("u1"), progress("p1", [{ label: "Using gmail send", status: "pending" }], "Waiting for your OK")];
  assert.deepEqual(currentActivity(items), { verb: "Waiting", rest: "for your OK", kind: "waiting" });
});

test("currentActivity: an approval card still waiting for an answer means waiting; an answered one doesn't", () => {
  const card = (status: string): ChatItem => ({ id: "a1", type: "tool_approval", toolUseId: "t1", toolName: "Sending an email", summary: "To: Sam", status }) as ChatItem;
  const working = progress("p1", [{ label: "Writing menu.html", status: "running" }]);
  assert.equal(currentActivity([user("u1"), working, card("pending")]).kind, "waiting");
  assert.equal(currentActivity([user("u1"), working, card("approved")]).kind, "making");
});
