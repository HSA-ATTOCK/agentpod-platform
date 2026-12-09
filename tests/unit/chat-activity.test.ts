import assert from "node:assert/strict";
import { test } from "node:test";
import { currentActivity, splitLabel } from "../../src/lib/chat-activity";
import type { ChatItem } from "../../src/types/chat";

const user = (id: string): ChatItem => ({ id, type: "user", text: "hi" }) as ChatItem;
const progress = (id: string, steps: { label: string; status: "done" | "running" | "pending" | "failed" }[], title = "Working on it"): ChatItem => ({
  id,
  type: "progress",
  title,
  steps: steps.map((s, i) => ({ id: `${id}-${i}`, ...s })),
});

test("splitLabel: the first word is the verb, the rest is what it's working on", () => {
  assert.deepEqual(splitLabel("Writing post.txt"), { verb: "Writing", rest: "post.txt" });
  assert.deepEqual(splitLabel("  Reading   example.com "), { verb: "Reading", rest: "example.com" });
  assert.deepEqual(splitLabel("Thinking"), { verb: "Thinking", rest: "" });
  assert.deepEqual(splitLabel(""), { verb: "Thinking", rest: "" });
});

test("currentActivity: shows the running step of the current task", () => {
  const items = [user("u1"), progress("p1", [
    { label: "Searching the web", status: "done" },
    { label: "Writing post.txt", status: "running" },
  ])];
  assert.deepEqual(currentActivity(items), { verb: "Writing", rest: "post.txt" });
});

test("currentActivity: thinking when nothing has started, or between steps", () => {
  assert.deepEqual(currentActivity([user("u1")]), { verb: "Thinking", rest: "" });
  assert.deepEqual(currentActivity([user("u1"), progress("p1", [{ label: "Searching the web", status: "done" }])]), { verb: "Thinking", rest: "" });
});

test("currentActivity: a running step from an earlier turn doesn't count", () => {
  const items = [user("u1"), progress("p1", [{ label: "Writing old.txt", status: "running" }]), user("u2")];
  assert.deepEqual(currentActivity(items), { verb: "Thinking", rest: "" });
});

test("currentActivity: waiting for an approval says so", () => {
  const items = [user("u1"), progress("p1", [{ label: "Using gmail send", status: "pending" }], "Waiting for your OK")];
  assert.deepEqual(currentActivity(items), { verb: "Waiting", rest: "for your OK" });
});
