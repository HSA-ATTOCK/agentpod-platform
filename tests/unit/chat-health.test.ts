import assert from "node:assert/strict";
import { test } from "node:test";
import { diagnoseChat, type ChatFacts } from "../../src/lib/baba/chat-health";

const MIN = 60_000;
const base: ChatFacts = { paused: false, taskStatus: "succeeded", idleMs: 60 * MIN, followed: false, session: { status: "idle", capLifted: true } };
const d = (facts: Partial<ChatFacts>) => diagnoseChat({ ...base, ...facts });

test("a finished chat is fine", () => {
  assert.equal(d({}).fix, null);
  assert.equal(d({}).stuck, false);
});

test("paused at the cap and waiting for Continue is fine", () => {
  const r = d({ paused: true, taskStatus: "paused", session: { status: "idle", capLifted: false } });
  assert.equal(r.stuck, false);
});

test("marked paused but the cap was already raised: stuck, catch up", () => {
  const r = d({ paused: true, taskStatus: "paused", session: { status: "idle", capLifted: true } });
  assert.equal(r.stuck, true);
  assert.equal(r.fix, "follow");
});

test("marked paused but Claude is working: stuck, follow it", () => {
  assert.equal(d({ paused: true, taskStatus: "paused", session: { status: "running", capLifted: true } }).fix, "follow");
});

test("running and followed is fine; running with nobody following is stuck", () => {
  assert.equal(d({ taskStatus: "running", followed: true, session: { status: "running", capLifted: true } }).stuck, false);
  assert.equal(d({ taskStatus: "running", followed: false, session: { status: "running", capLifted: true } }).fix, "follow");
  assert.equal(d({ taskStatus: "running", followed: false, session: { status: "rescheduling", capLifted: true } }).fix, "follow");
});

test("marked running but Claude has stopped: fine for a moment, stuck after a few minutes", () => {
  assert.equal(d({ taskStatus: "running", followed: true, idleMs: 1 * MIN, session: { status: "idle", capLifted: true } }).stuck, false);
  assert.equal(d({ taskStatus: "running", followed: true, idleMs: 10 * MIN, session: { status: "idle", capLifted: true } }).fix, "follow");
  assert.equal(d({ taskStatus: "running", followed: false, idleMs: 1 * MIN, session: { status: "idle", capLifted: true } }).fix, "follow");
});

test("waiting for an OK on an idle session is fine", () => {
  assert.equal(d({ taskStatus: "needs_approval", session: { status: "idle", capLifted: true } }).stuck, false);
});

test("Claude's session has ended (or is gone) while the chat still looks active: mark the task failed", () => {
  for (const session of [{ status: "terminated" as const, capLifted: true }, "missing" as const]) {
    for (const taskStatus of ["running", "needs_approval", "paused"] as const) {
      const r = d({ taskStatus, session });
      assert.equal(r.fix, "fail", `${taskStatus} ${JSON.stringify(session)}`);
    }
  }
  assert.equal(d({ paused: true, taskStatus: "succeeded", session: "missing" }).fix, "fail");
});

test("an ended session on a finished chat is fine", () => {
  assert.equal(d({ taskStatus: "succeeded", session: { status: "terminated", capLifted: true } }).stuck, false);
  assert.equal(d({ taskStatus: "failed", session: "missing" }).stuck, false);
});

test("a chat with no Claude session isn't checked", () => {
  assert.equal(d({ taskStatus: "running", session: null }).stuck, false);
});

test("every stuck answer explains itself", () => {
  const r = d({ paused: true, taskStatus: "paused", session: { status: "idle", capLifted: true } });
  assert.match(r.summary, /cap/i);
});

test("paused but Claude is working, even with the cap still reached: follow it", () => {
  assert.equal(d({ paused: true, taskStatus: "paused", session: { status: "running", capLifted: false } }).fix, "follow");
});

test("waiting for an OK while Claude works with nobody following: follow it", () => {
  assert.equal(d({ taskStatus: "needs_approval", followed: false, session: { status: "running", capLifted: true } }).fix, "follow");
  assert.equal(d({ taskStatus: "needs_approval", followed: true, session: { status: "running", capLifted: true } }).stuck, false);
});

test("shown as finished while Claude works with nobody following: follow it", () => {
  assert.equal(d({ taskStatus: "succeeded", followed: false, session: { status: "running", capLifted: true } }).fix, "follow");
  assert.equal(d({ taskStatus: "succeeded", followed: true, session: { status: "running", capLifted: true } }).stuck, false);
});
