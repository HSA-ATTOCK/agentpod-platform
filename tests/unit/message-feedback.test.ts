import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanNote, feedbackContext, NOTE_MAX } from "../../src/lib/feedback/context";
import type { ChatItem } from "../../src/types/chat";

const user = (id: string, text: string): ChatItem => ({ id, type: "user", text }) as ChatItem;
const text = (id: string, value: string): ChatItem => ({ id, type: "text", text: value });
const markdown = (id: string, value: string): ChatItem => ({ id, type: "markdown", text: value });
const progress = (id: string, title: string): ChatItem => ({
  id,
  type: "progress",
  title,
  steps: [{ id: `${id}-1`, label: "Searched the web", status: "done" }],
});

test("feedbackContext: a reply keeps its text and the question asked just before it", () => {
  const items = [user("u1", "first question"), text("t1", "first reply"), user("u2", "  write me a post  "), markdown("m1", "Here is your **post**")];
  const context = feedbackContext(items, "m1");
  assert.ok(context);
  assert.equal(context.request, "write me a post");
  assert.match(context.message, /Here is your/);
});

test("feedbackContext: a Done block also carries the reply that follows it in the same turn", () => {
  const items = [user("u1", "research acme"), progress("p1", "Done"), text("t1", "Acme makes rockets."), user("u2", "thanks"), text("t2", "Any time")];
  const context = feedbackContext(items, "p1");
  assert.ok(context);
  assert.equal(context.request, "research acme");
  assert.match(context.message, /Reply:\nAcme makes rockets\./);
  assert.doesNotMatch(context.message, /Any time/, "stops at the next question");
});

test("feedbackContext: unknown items and the person's own messages can't be rated", () => {
  const items = [user("u1", "hi"), text("t1", "hello")];
  assert.equal(feedbackContext(items, "nope"), null);
  assert.equal(feedbackContext(items, "u1"), null);
});

test("feedbackContext: a reply with no question before it has an empty request", () => {
  assert.equal(feedbackContext([text("t1", "Welcome!")], "t1")?.request, "");
});

test("feedbackContext: very long messages are clipped", () => {
  const context = feedbackContext([user("u1", "q".repeat(5000)), text("t1", "a".repeat(9000))], "t1");
  assert.ok(context);
  assert.equal(context.message.length, 4000);
  assert.equal(context.request.length, 2000);
  assert.ok(context.message.endsWith("…"));
});

test("cleanNote: trims, caps the length and ignores anything that isn't text", () => {
  assert.equal(cleanNote("  too long  "), "too long");
  assert.equal(cleanNote("x".repeat(NOTE_MAX + 50)).length, NOTE_MAX);
  assert.equal(cleanNote(undefined), "");
  assert.equal(cleanNote(42), "");
});
