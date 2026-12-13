import { test } from "node:test";
import assert from "node:assert/strict";
import { settleBeforeMessage, skipWaitingSteps, SKIPPED_NOTE, type WaitingEvent } from "../../src/lib/baba/waiting-steps";

/** Events as Claude lists them newest first. */
function setup(events: WaitingEvent[], declines: Record<string, "declined" | "not_found" | "approved" | "rejected"> = {}) {
  const sent: unknown[][] = [];
  const declined: string[] = [];
  return {
    sent,
    declined,
    deps: {
      events: async function* () {
        for (const e of events) yield e;
      },
      send: async (batch: unknown[]) => {
        sent.push(batch);
      },
      decline: async (toolUseId: string) => {
        declined.push(toolUseId);
        return declines[toolUseId] ?? "declined";
      },
    },
  };
}

const pick = (o: { skipped: string[]; busy: string[] }) => ({ skipped: o.skipped, busy: o.busy });
const idle = (ids: string[]) => ({ id: "sevt_idle", type: "session.status_idle", stop_reason: { type: "requires_action", event_ids: ids } });

test("an unanswered approval card is declined with a note to follow the new message", async () => {
  const s = setup([idle(["sevt_tool"]), { id: "sevt_tool", type: "agent.custom_tool_use", name: "github_create_repo" }, { id: "x", type: "user.message" }]);
  const out = await skipWaitingSteps(s.deps);
  assert.deepEqual({ skipped: out.skipped, busy: out.busy }, { skipped: ["sevt_tool"], busy: [] });
  assert.deepEqual(s.declined, ["sevt_tool"]);
  assert.deepEqual(s.sent, []);
});

test("a built-in step waiting for permission is denied with the same note", async () => {
  const s = setup([idle(["sevt_bash"]), { id: "sevt_bash", type: "agent.tool_use", name: "bash" }]);
  const out = await skipWaitingSteps(s.deps);
  assert.deepEqual(out.skipped, ["sevt_bash"]);
  assert.deepEqual(s.sent, [[{ type: "user.tool_confirmation", tool_use_id: "sevt_bash", result: "deny", deny_message: SKIPPED_NOTE }]]);
  assert.deepEqual(s.declined, []);
});

test("a custom step with no approval card is left to the step that's running it", async () => {
  const s = setup([idle(["sevt_c"]), { id: "sevt_c", type: "agent.custom_tool_use", name: "search_web" }], { sevt_c: "not_found" });
  const out = await skipWaitingSteps(s.deps);
  assert.deepEqual(pick(out), { skipped: [], busy: [] });
  assert.deepEqual(out.running, ["sevt_c"]);
  assert.deepEqual(s.sent, []);
});

test("...but with answerUnknown (its answer was lost) it gets an answer", async () => {
  const s = setup([idle(["sevt_c"]), { id: "sevt_c", type: "agent.custom_tool_use", name: "memory_list" }], { sevt_c: "not_found" });
  const out = await skipWaitingSteps({ ...s.deps, answerUnknown: true });
  assert.deepEqual(out.skipped, ["sevt_c"]);
  assert.deepEqual(s.sent, [[{ type: "user.custom_tool_result", custom_tool_use_id: "sevt_c", content: [{ type: "text", text: SKIPPED_NOTE }], is_error: true }]]);
});

test("a step already approved and still running is reported busy, not answered twice", async () => {
  const s = setup([idle(["sevt_deploy"]), { id: "sevt_deploy", type: "agent.custom_tool_use", name: "vercel_deploy" }], { sevt_deploy: "approved" });
  const out = await skipWaitingSteps(s.deps);
  assert.deepEqual({ skipped: out.skipped, busy: out.busy }, { skipped: [], busy: ["sevt_deploy"] });
  assert.deepEqual(s.sent, []);
});

test("nothing is waiting: Baba is running or finished its turn", async () => {
  for (const latest of [
    { id: "r", type: "session.status_running" },
    { id: "i", type: "session.status_idle", stop_reason: { type: "end_turn" } },
  ]) {
    const s = setup([latest, idle(["old"]), { id: "old", type: "agent.custom_tool_use", name: "github_create_repo" }]);
    assert.deepEqual(pick(await skipWaitingSteps(s.deps)), { skipped: [], busy: [] });
    assert.deepEqual(s.declined, []);
    assert.deepEqual(s.sent, []);
  }
});

test("several waiting steps are all answered", async () => {
  const s = setup([
    idle(["a", "b"]),
    { id: "b", type: "agent.mcp_tool_use", name: "slack_post" },
    { id: "a", type: "agent.custom_tool_use", name: "github_push" },
  ]);
  const out = await skipWaitingSteps(s.deps);
  assert.deepEqual(out.skipped.sort(), ["a", "b"]);
  assert.deepEqual(s.declined, ["a"]);
  assert.equal(s.sent.length, 1);
});

test("a waiting step that can't be found is left alone", async () => {
  const s = setup([idle(["gone"])]);
  assert.deepEqual(pick(await skipWaitingSteps(s.deps)), { skipped: [], busy: ["gone"] });
  assert.deepEqual(s.sent, []);
});

test("a card rejected earlier whose answer never reached Claude is answered again (a failed send is fine)", async () => {
  const s = setup([idle(["r"]), { id: "r", type: "agent.custom_tool_use", name: "github_push" }], { r: "rejected" });
  const out = await skipWaitingSteps(s.deps);
  assert.deepEqual({ skipped: out.skipped, busy: out.busy }, { skipped: ["r"], busy: [] });
  assert.equal(s.sent.length, 1);
  const failing = setup([idle(["r"]), { id: "r", type: "agent.custom_tool_use", name: "github_push" }], { r: "rejected" });
  failing.deps.send = async () => {
    throw new Error("not waiting");
  };
  assert.deepEqual(pick(await skipWaitingSteps(failing.deps)), { skipped: ["r"], busy: [] });
});

/** A session whose events change as answers arrive: `after` replaces the list once something was sent. */
function live(before: WaitingEvent[], afterSend: WaitingEvent[][]) {
  let events = before;
  const sent: unknown[][] = [];
  let sends = 0;
  const deps = {
    events: async function* () {
      for (const e of events) yield e;
    },
    send: async (batch: unknown[]) => {
      sent.push(batch);
      events = afterSend[Math.min(sends++, afterSend.length - 1)];
    },
    decline: async () => "not_found" as const,
    sleep: async () => {},
    timeoutMs: 50,
    pollMs: 1,
  };
  return { deps, sent };
}

test("settle: answers the waiting step, then waits for Claude to be idle again before the message goes in", async () => {
  const tool = { id: "t1", type: "agent.custom_tool_use", name: "github_create_repo" };
  const s = live([idle(["t1"]), tool], [[{ id: "idle2", type: "session.status_idle", stop_reason: { type: "end_turn" } }, { id: "m", type: "agent.message" }, idle(["t1"]), tool]]);
  const out = await settleBeforeMessage(s.deps);
  assert.deepEqual(out, { skipped: ["t1"], busy: [] });
  assert.equal(s.sent.length, 1);
});

test("settle: a reaction that asks for another OK is answered too", async () => {
  const t1 = { id: "t1", type: "agent.custom_tool_use", name: "github_create_repo" };
  const t2 = { id: "t2", type: "agent.custom_tool_use", name: "github_create_repo" };
  const s = live([idle(["t1"]), t1], [
    [{ ...idle(["t2"]), id: "idle2" }, t2, idle(["t1"]), t1],
    [{ id: "idle3", type: "session.status_idle", stop_reason: { type: "end_turn" } }],
  ]);
  const out = await settleBeforeMessage(s.deps);
  assert.deepEqual(out, { skipped: ["t1", "t2"], busy: [] });
  assert.equal(s.sent.length, 2);
});

test("settle: still running after the time limit is reported as slow (the message goes in anyway)", async () => {
  const t1 = { id: "t1", type: "agent.custom_tool_use", name: "github_create_repo" };
  const s = live([idle(["t1"]), t1], [[{ id: "r", type: "session.status_running" }, idle(["t1"]), t1]]);
  const out = await settleBeforeMessage(s.deps);
  assert.deepEqual(out, { skipped: ["t1"], busy: [], slow: true });
});

test("settle: nothing waiting means nothing sent and no waiting", async () => {
  let slept = 0;
  const s = live([{ id: "i", type: "session.status_idle", stop_reason: { type: "end_turn" } }], [[]]);
  s.deps.sleep = async () => {
    slept++;
  };
  assert.deepEqual(await settleBeforeMessage(s.deps), { skipped: [], busy: [] });
  assert.equal(slept, 0);
  assert.equal(s.sent.length, 0);
});

test("settle: a still-running approved step stops the message with busy", async () => {
  const s = live([idle(["d"]), { id: "d", type: "agent.custom_tool_use", name: "vercel_deploy" }], [[]]);
  s.deps.decline = async () => "approved" as const as never;
  assert.deepEqual(await settleBeforeMessage(s.deps), { skipped: [], busy: ["d"] });
});

test("settle: a step Baba's server is running (no card) is waited for, not answered", async () => {
  const t1 = { id: "t1", type: "agent.custom_tool_use", name: "search_web" };
  let polls = 0;
  const s = live([idle(["t1"]), t1], [[]]);
  const done = [{ id: "idle2", type: "session.status_idle", stop_reason: { type: "end_turn" } }, idle(["t1"]), t1];
  const before = [idle(["t1"]), t1];
  s.deps.events = async function* () {
    for (const e of polls >= 2 ? done : before) yield e;
  };
  s.deps.sleep = async () => {
    polls++;
  };
  const out = await settleBeforeMessage(s.deps);
  assert.deepEqual(out, { skipped: [], busy: [] });
  assert.equal(s.sent.length, 0);
});

test("settle: a step with no card that never gets its answer is answered after the wait", async () => {
  const t1 = { id: "t1", type: "agent.custom_tool_use", name: "search_web" };
  const s = live([idle(["t1"]), t1], [[{ id: "idle2", type: "session.status_idle", stop_reason: { type: "end_turn" } }]]);
  const out = await settleBeforeMessage(s.deps);
  assert.deepEqual(out, { skipped: ["t1"], busy: [] });
  assert.equal(s.sent.length, 1);
});
