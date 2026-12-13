/**
 * Following a task on the server (src/lib/baba/stream-turn.ts) against a fake Claude API over real HTTP:
 * - Claude's event stream closes mid-task: it reconnects and catches up on what it missed, once each;
 * - a temporary error stops the task: it tells Baba to carry on from where it stopped;
 * - an error that a retry can't fix (no credit), or an old failure found later, isn't carried on;
 * - a file Baba saved is offered even when Claude lists it several seconds after the task ends.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import type { BabaStreamEvent } from "../../src/lib/baba/protocol";

type Ev = Record<string, unknown> & { id: string; type: string };

const state = {
  history: [] as Ev[],
  /** What each new event-stream connection sends before it closes (or stays open: `hold`). */
  streams: [] as { events: Ev[]; hold?: boolean }[],
  connections: 0,
  sent: [] as Ev[],
  /** Runs when Baba's server sends events (e.g. the automatic carry-on): what happens next on Claude's side. */
  onSend: (() => {}) as (events: Ev[]) => void,
  /** The session's saved files on each look (1 = the first), and how many looks there were. */
  files: undefined as ((look: number) => Record<string, unknown>[]) | undefined,
  fileLooks: 0,
  /** What Claude says the session is doing when asked. */
  sessionStatus: "running",
  /** The session's cap and spend in cents, as Claude reports them (none: not given). */
  sessionCap: undefined as { cap: string | null; spent: string } | undefined,
};

let n = 0;
const at = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const ev = (type: string, extra: Record<string, unknown> = {}, msAgo = 0): Ev => ({ id: `ev_${++n}`, type, processed_at: at(msAgo), ...extra });
const userMessage = (text: string) => ev("user.message", { content: [{ type: "text", text }] });
const agentMessage = (text: string) => ev("agent.message", { content: [{ type: "text", text }] });
const idle = (stop: string, msAgo = 0) => ev("session.status_idle", { stop_reason: { type: stop } }, msAgo);
const sessionError = (type: string) => ev("session.error", { error: { type, message: `${type} happened`, retry_status: { type: "exhausted" } } });

function json(res: ServerResponse, body: unknown) {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (process.env.DEBUG_FAKE) console.error("FAKE", req.method, url.pathname + url.search);
  if (url.pathname.endsWith("/events/stream")) {
    const script = state.streams[state.connections++] ?? { events: [], hold: true };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.flushHeaders();
    for (const event of script.events) res.write(`event: message\ndata: ${JSON.stringify(event)}\n\n`);
    if (!script.hold) res.end();
    return;
  }
  if (url.pathname.endsWith("/events") && req.method === "POST") {
    const body = (await readBody(req)) as { events: Ev[] };
    const events = body.events.map((e) => ({ ...e, id: `sent_${++n}`, processed_at: at() }));
    state.sent.push(...events);
    state.history.push(...events);
    state.onSend(events);
    return json(res, { data: events });
  }
  if (url.pathname.endsWith("/events")) return json(res, { data: state.history, next_page: null });
  if (url.pathname.startsWith("/v1/sessions/")) return json(res, {
      id: "sess_1",
      type: "session",
      status: state.sessionStatus,
      ...(state.sessionCap
        ? {
            budget: state.sessionCap.cap === null ? null : { type: "limit", max_list_cost: { amount: state.sessionCap.cap, currency: "USD" } },
            usage: { list_cost: { amount: state.sessionCap.spent, currency: "USD" } },
          }
        : {}),
    });
  if (url.pathname.startsWith("/v1/files")) {
    const look = ++state.fileLooks;
    const data = state.files ? state.files(look) : [{ id: "file_1", type: "file", filename: "out.txt", size_bytes: 3, created_at: at(), mime_type: "text/plain" }];
    return json(res, { data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
  }
  res.writeHead(404).end();
});

let runTurn: typeof import("../../src/lib/baba/stream-turn").runTurn;
let AUTO_CONTINUE_TAG: string;
let timings: typeof import("../../src/lib/baba/stream-turn").turnTimings;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const mod = await import("../../src/lib/baba/stream-turn");
  runTurn = mod.runTurn;
  AUTO_CONTINUE_TAG = mod.AUTO_CONTINUE_TAG;
  mod.turnTimings.autoContinueDelaysMs = [5, 5];
  mod.turnTimings.reconnectBaseMs = 5;
  mod.turnTimings.reconnectMaxMs = 20;
  mod.turnTimings.quietCheckMs = 40;
  mod.turnTimings.liftedRecheckMs = 5;
  timings = mod.turnTimings;
  const outputs = await import("../../src/lib/baba/output-files");
  outputs.outputTimings.checkMs = 5;
  outputs.outputTimings.waitMs = 400;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  state.history = [];
  state.streams = [];
  state.connections = 0;
  state.sent = [];
  state.onSend = () => {};
  state.files = undefined;
  state.fileLooks = 0;
  state.sessionStatus = "running";
  state.sessionCap = undefined;
});

async function run(catchUp = false) {
  const events: BabaStreamEvent[] = [];
  const finishes: string[] = [];
  const controller = new AbortController();
  await runTurn({
    logName: "test",
    catchUp,
    prepare: async () => "sess_1",
    emit: (event) => events.push(event),
    track: { event: () => {}, finish: async (reason) => void finishes.push(reason) },
    signal: controller.signal,
  });
  controller.abort(); // close any stream left open
  return { events, finishes, messages: events.flatMap((e) => (e.type === "message" ? [e.text] : [])) };
}

test("reconnects after Claude's stream closes mid-task and catches up on what it missed, once each", async () => {
  const first = agentMessage("Started the research");
  const missed = agentMessage("Finished the design spec");
  const end = idle("end_turn");
  state.history = [userMessage("Build my site"), first];
  // The stream closes after one message; meanwhile the task carries on and ends
  state.streams = [{ events: [first] }];
  const original = state.history;
  server.once("request", () => {
    // by the time Baba's server reconnects, Claude has moved on
    setTimeout(() => original.push(missed, end), 0);
  });

  const { events, finishes, messages } = await run();
  assert.deepEqual(messages, ["Started the research", "Finished the design spec"]);
  assert.ok(state.connections >= 2, "reconnected");
  assert.equal(events.at(-1)?.type, "done");
  assert.equal((events.at(-1) as { reason: string }).reason, "end_turn");
  assert.deepEqual(finishes, ["end_turn"]);
  assert.equal(events.filter((e) => e.type === "error").length, 0);
});

test("carries on from where it stopped after a temporary error, without showing an error", async () => {
  const err = sessionError("model_overloaded_error");
  const failed = idle("retries_exhausted");
  state.history = [userMessage("Build my site"), err, failed];
  state.streams = [{ events: [err, failed] }];
  state.onSend = (sent) => {
    if (sent[0]?.type !== "user.message") return;
    state.history.push(ev("session.status_running"), agentMessage("Picked up where I left off"), idle("end_turn"));
  };

  const { events, finishes, messages } = await run();
  const carryOn = state.sent.find((e) => e.type === "user.message");
  assert.ok(carryOn, "sent a message to carry on");
  const text = (carryOn!.content as { text: string }[])[0].text;
  assert.ok(text.startsWith(AUTO_CONTINUE_TAG));
  assert.match(text, /from where you stopped/);
  assert.deepEqual(messages, ["Picked up where I left off"]);
  assert.equal(events.filter((e) => e.type === "error").length, 0);
  const step = events.findLast((e) => e.type === "step" && e.id.startsWith("auto-continue-"));
  assert.equal(step?.type === "step" && step.status, "done");
  assert.deepEqual(finishes, ["end_turn"]);
});

test("stops after two automatic tries, and says how to carry on", async () => {
  const err = sessionError("model_overloaded_error");
  state.history = [userMessage("Build my site"), err, idle("retries_exhausted")];
  state.streams = [{ events: state.history.slice(1) }];
  // Every carry-on fails the same way
  state.onSend = (sent) => {
    if (sent[0]?.type === "user.message") state.history.push(ev("session.status_running"), sessionError("model_overloaded_error"), idle("retries_exhausted"));
  };
  const { events, finishes } = await run();
  assert.equal(state.sent.filter((e) => e.type === "user.message").length, 2);
  const errors = events.filter((e) => e.type === "error");
  assert.equal(errors.length, 1);
  assert.match(errors[0].type === "error" ? errors[0].message : "", /Press Continue/);
  assert.deepEqual(finishes, ["failed"]);
});

test("doesn't carry on when the AI account is out of credit", async () => {
  const err = sessionError("billing_error");
  const failed = idle("retries_exhausted");
  state.history = [userMessage("Build my site"), err, failed];
  state.streams = [{ events: [err, failed] }];
  const { events, finishes } = await run();
  assert.equal(state.sent.length, 0);
  const error = events.find((e) => e.type === "error");
  assert.match(error?.type === "error" ? error.message : "", /run out of credit/);
  assert.deepEqual(finishes, ["failed"]);
});

test("opening an old chat that failed hours ago doesn't restart the work", async () => {
  state.history = [userMessage("Build my site"), sessionError("model_overloaded_error"), idle("retries_exhausted", 2 * 60 * 60 * 1000)];
  const { finishes } = await run(true);
  assert.equal(state.sent.length, 0);
  assert.deepEqual(finishes, ["failed"]);
});

test("a task carried on earlier counts from the person's own message, not the automatic one", async () => {
  state.history = [
    userMessage("Build my site"),
    agentMessage("Started"),
    sessionError("model_overloaded_error"),
    idle("retries_exhausted"),
    { ...userMessage(`${AUTO_CONTINUE_TAG} carry on`) },
    ev("session.status_running"),
    agentMessage("Carried on"),
    idle("end_turn"),
  ];
  const { messages, finishes } = await run(true);
  assert.deepEqual(messages, ["Started", "Carried on"]);
  assert.deepEqual(finishes, ["end_turn"]);
});

const savedFile = (name: string, id = `file_${name}`) => ({ id, type: "file", filename: name, size_bytes: 11, created_at: at(), mime_type: "text/plain", downloadable: true });
const write = (path: string) => ev("agent.tool_use", { name: "write", input: { file_path: path, content: "x" } });
const offered = (events: BabaStreamEvent[]) => events.flatMap((e) => (e.type === "files" ? e.files.map((f) => f.name) : []));

test("a file Baba saved is offered even when Claude lists it several seconds after the task ends (the live smoke test's missing file)", async () => {
  // As on 11 December: written, task over, listed 4.3 s later (here: on the fifth look)
  state.history = [userMessage("Make a text file"), write("/mnt/session/outputs/smoke.txt"), agentMessage("saved"), idle("end_turn")];
  state.files = (look) => (look >= 5 ? [savedFile("smoke.txt")] : []);
  const { events, finishes } = await run(true);
  assert.deepEqual(offered(events), ["smoke.txt"]);
  assert.ok(state.fileLooks >= 5);
  assert.equal(events.at(-1)?.type, "done");
  assert.deepEqual(finishes, ["end_turn"]);
});

test("every file Baba saved is offered, not just the first one listed", async () => {
  state.history = [userMessage("Make two files"), write("/mnt/session/outputs/a.txt"), write("/mnt/session/outputs/b.txt"), agentMessage("Both saved"), idle("end_turn")];
  state.files = (look) => (look >= 4 ? [savedFile("b.txt"), savedFile("a.txt")] : [savedFile("a.txt")]);
  const { events } = await run(true);
  assert.deepEqual(offered(events).sort(), ["a.txt", "b.txt"]);
});

test("a reply that saved nothing isn't kept waiting: three quick looks, as before", async () => {
  state.history = [userMessage("What is 6 times 7?"), agentMessage("42"), idle("end_turn")];
  state.files = () => [];
  const started = Date.now();
  const { events, finishes } = await run(true);
  assert.equal(state.fileLooks, 3);
  assert.ok(Date.now() - started < 300, "didn't wait for files");
  assert.deepEqual(offered(events), []);
  assert.deepEqual(finishes, ["end_turn"]);
});

test("a saved file that never shows up: it stops looking after the wait and still finishes", async () => {
  state.history = [userMessage("Make a file"), write("/mnt/session/outputs/lost.txt"), agentMessage("saved"), idle("end_turn")];
  state.files = () => [];
  const { events, finishes } = await run(true);
  assert.deepEqual(offered(events), []);
  assert.equal(events.at(-1)?.type, "done");
  assert.deepEqual(finishes, ["end_turn"]);
  assert.equal(events.filter((e) => e.type === "error").length, 0);
});

// ---- Waiting for a person's OK (live smoke test, step 4) ----
// Claude's own "waiting for you" event comes the same moment as the step; asked straight after, the
// session can still say "running" (this fake always does), and nothing else comes until someone answers.
const toolUse = (name: string) => ev("agent.custom_tool_use", { name, input: { name: "Baba smoke test" } });
const waitingOn = (...ids: string[]) => ev("session.status_idle", { stop_reason: { type: "requires_action", event_ids: ids } });

/** One turn with custom tools; gives up listening after `ms` (as a person would see a turn that never ends). */
async function runWithTools(needsOk: Set<string>, ms = 1500, catchUp = false) {
  const events: BabaStreamEvent[] = [];
  const finishes: string[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  await runTurn({
    logName: "test",
    catchUp,
    prepare: async () => "sess_1",
    emit: (event) => events.push(event),
    track: { event: () => {}, finish: async (reason) => void finishes.push(reason) },
    customTools: async (event, _session, emit) => {
      if (!needsOk.has(event.name)) return "handled"; // run straight away (its result is sent)
      emit({ type: "approval", toolUseId: event.id, toolName: "Updating workspace details", summary: "name: Baba smoke test" });
      return "awaiting_approval";
    },
    signal: controller.signal,
  });
  clearTimeout(timer);
  controller.abort();
  return { events, finishes, done: events.find((e) => e.type === "done") as { reason: string } | undefined };
}

test("a step waiting for the person's OK ends the turn, even when Claude still says 'running' just after (the smoke test's endless Stop button)", async () => {
  const rename = toolUse("app_update_workspace");
  state.history = [userMessage("Rename this workspace"), rename, ev("session.thread_status_idle", { stop_reason: { type: "requires_action", event_ids: [rename.id] } }), ev("session.usage", { usage: { list_cost: { amount: "1", currency: "USD" } } }), waitingOn(rename.id)];
  state.streams = [{ events: state.history.slice(1), hold: true }]; // Claude's stream stays open, quiet
  const started = Date.now();
  const { events, finishes, done } = await runWithTools(new Set(["app_update_workspace"]));
  assert.equal(done?.reason, "needs_approval", `the turn didn't end (got: ${events.map((e) => e.type).join(", ")})`);
  assert.ok(Date.now() - started < 1000, "ended straight away, not when the listener gave up");
  assert.deepEqual(finishes, ["needs_approval"]);
  assert.equal(events.filter((e) => e.type === "approval").length, 1);
});

test("two steps at once, one done straight away and one waiting for an OK: the turn waits for the OK", async () => {
  const look = toolUse("app_get_workspace");
  const rename = toolUse("app_update_workspace");
  state.history = [userMessage("Rename this workspace"), look, rename, waitingOn(look.id, rename.id)];
  state.streams = [{ events: state.history.slice(1), hold: true }];
  const { done } = await runWithTools(new Set(["app_update_workspace"]));
  assert.equal(done?.reason, "needs_approval");
});

test("a 'waiting for you' Claude event for a step nobody asked the person about doesn't end the turn by itself", async () => {
  const look = toolUse("app_get_workspace");
  // Claude waits on something this turn never saw (and its status says it's running): keep following
  state.history = [userMessage("Look at the workspace"), look, waitingOn("sevt_unknown")];
  state.streams = [{ events: state.history.slice(1), hold: true }];
  const { done } = await runWithTools(new Set(), 600);
  assert.equal(done, undefined);
});

test("opening the chat again while it waits for an OK (catching up from Claude's record) ends with 'waiting for your OK' too", async () => {
  const rename = toolUse("app_update_workspace");
  state.history = [userMessage("Rename this workspace"), rename, waitingOn(rename.id)];
  state.streams = [{ events: [], hold: true }];
  const started = Date.now();
  const { done, events } = await runWithTools(new Set(["app_update_workspace"]), 1500, true);
  assert.equal(done?.reason, "needs_approval", `the turn didn't end (got: ${events.map((e) => e.type).join(", ")})`);
  assert.ok(Date.now() - started < 1000);
});

// ---- Continue after the spending cap when nothing was left to do (the user's endless cap loop) ----
// Baba's last step can finish its work AND cross the cap: Claude still pauses the session at the cap.
// Raising the cap then has nothing to resume, so Claude stays idle and sends nothing more.
const budgetRaised = (cents: string) => ev("session.updated", { budget: { type: "limit", max_list_cost: { amount: cents, currency: "USD" } } });

test("Continue on a task that had already finished its work ends as done, instead of waiting forever and pausing again", async () => {
  state.history = [userMessage("Build my site"), agentMessage("Your website is ready."), idle("budget_reached")];
  state.sessionStatus = "idle";
  const raised = budgetRaised("1178");
  // Claude's stream reports the new cap, then nothing (no "running": there's no work left)
  state.streams = [{ events: [raised], hold: true }];
  const events: BabaStreamEvent[] = [];
  const finishes: string[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  await runTurn({
    logName: "test",
    prepare: async () => "sess_1",
    kickoff: async () => void state.history.push(raised),
    emit: (event) => events.push(event),
    track: { event: () => {}, finish: async (reason) => void finishes.push(reason) },
    customTools: async () => "handled",
    signal: controller.signal,
  });
  clearTimeout(timer);
  controller.abort();
  const done = events.find((e) => e.type === "done") as { reason: string } | undefined;
  assert.equal(done?.reason, "end_turn", `the turn didn't end as done (got: ${events.map((e) => e.type).join(", ")})`);
  assert.deepEqual(finishes, ["end_turn"]);
});

test("catching up on a chat whose cap was raised after the pause doesn't pause it again", async () => {
  state.history = [userMessage("Build my site"), agentMessage("Your website is ready."), idle("budget_reached"), budgetRaised("1178")];
  state.sessionStatus = "idle";
  state.streams = [{ events: [], hold: true }];
  const { done, finishes } = await runWithTools(new Set(), 2000, true);
  assert.equal(done?.reason, "end_turn");
  assert.deepEqual(finishes, ["end_turn"]);
});

test("a task still paused at its cap (no cap raised since) stays paused when caught up", async () => {
  state.history = [userMessage("Build my site"), agentMessage("Working on it"), idle("budget_reached")];
  state.sessionStatus = "idle";
  state.streams = [{ events: [], hold: true }];
  const { done } = await runWithTools(new Set(), 2000, true);
  assert.equal(done?.reason, "budget_reached");
});

test("an update that didn't change the cap (e.g. the chat's model notes) doesn't lift the pause", async () => {
  state.history = [userMessage("Build my site"), agentMessage("Working on it"), idle("budget_reached"), ev("session.updated", { metadata: { baba_model: "x" } })];
  state.sessionStatus = "idle";
  state.streams = [{ events: [], hold: true }];
  const { done } = await runWithTools(new Set(), 2000, true);
  assert.equal(done?.reason, "budget_reached");
});

test("a quiet stream while Claude is still working doesn't end the turn", async () => {
  state.history = [userMessage("Build my site")];
  state.sessionStatus = "running";
  state.streams = [{ events: [], hold: true }];
  const { done } = await runWithTools(new Set(), 500);
  assert.equal(done, undefined);
});

// ---- Reloading the chat after Continue (the user's second report: the card is back after every reload) ----
// Claude's history may hold no record of the raised cap: the session itself says what the cap is now.
test("reloading a chat whose cap was raised (Claude's history still ends at the cap) ends as done straight away, not paused", async () => {
  state.history = [userMessage("Copy stanzacleans.com"), agentMessage("The updated zips are in your files."), idle("budget_reached")];
  state.sessionStatus = "idle";
  state.sessionCap = { cap: "1178", spent: "1078" };
  state.streams = [{ events: [], hold: true }];
  // Quiet checks far off: only the catch-up itself can end it within the test
  const quiet = timings.quietCheckMs;
  timings.quietCheckMs = 60_000;
  try {
    const { done, finishes } = await runWithTools(new Set(), 1000, true);
    assert.equal(done?.reason, "end_turn");
    assert.deepEqual(finishes, ["end_turn"]);
  } finally {
    timings.quietCheckMs = quiet;
  }
});

test("a cap removed altogether counts as lifted too", async () => {
  state.history = [userMessage("Copy stanzacleans.com"), agentMessage("Done."), idle("budget_reached")];
  state.sessionStatus = "idle";
  state.sessionCap = { cap: null, spent: "1078" };
  state.streams = [{ events: [], hold: true }];
  const { done } = await runWithTools(new Set(), 2000, true);
  assert.equal(done?.reason, "end_turn");
});

test("reloading a chat still at its cap (spend has reached the cap) keeps it paused", async () => {
  state.history = [userMessage("Copy stanzacleans.com"), agentMessage("Working on it"), idle("budget_reached")];
  state.sessionStatus = "idle";
  state.sessionCap = { cap: "1178", spent: "1178" };
  state.streams = [{ events: [], hold: true }];
  const { done } = await runWithTools(new Set(), 2000, true);
  assert.equal(done?.reason, "budget_reached");
});

test("reloading after the cap was raised while Baba is working again: keeps following, doesn't pause", async () => {
  state.history = [userMessage("Copy stanzacleans.com"), agentMessage("Working on it"), idle("budget_reached")];
  state.sessionStatus = "running";
  state.sessionCap = { cap: "1178", spent: "1100" };
  state.streams = [{ events: [], hold: true }];
  const { done } = await runWithTools(new Set(), 500, true);
  assert.equal(done, undefined);
});

// ---- Automatic top-up (Settings → AI & spending) ----
async function runWithTopup(topup: () => Promise<number>, catchUp = false) {
  const events: BabaStreamEvent[] = [];
  const finishes: string[] = [];
  let calls = 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  await runTurn({
    logName: "test",
    catchUp,
    prepare: async () => "sess_1",
    emit: (event) => events.push(event),
    track: { event: () => {}, finish: async (reason) => void finishes.push(reason) },
    customTools: async () => "handled",
    onBudgetReached: async () => {
      calls++;
      return topup();
    },
    signal: controller.signal,
  });
  clearTimeout(timer);
  controller.abort();
  return { events, finishes, calls, messages: events.flatMap((e) => (e.type === "message" ? [e.text] : [])) };
}

test("at the cap with an automatic top-up allowed: the cap is raised and Baba carries on, no paused card", async () => {
  const pause = idle("budget_reached");
  state.history = [userMessage("Build my site"), pause];
  state.streams = [{ events: [pause] }];
  const { events, finishes, calls, messages } = await runWithTopup(async () => {
    const after = [ev("session.status_running"), agentMessage("Finished the site"), idle("end_turn")];
    state.history.push(...after);
    state.streams.push({ events: after });
    return 100;
  });
  assert.equal(calls, 1);
  assert.deepEqual(finishes, ["end_turn"]);
  assert.deepEqual(messages, ["Finished the site"]);
  const step = events.find((e) => e.type === "step" && /automatically/.test(e.label));
  assert.ok(step, "the chat says the cap was raised automatically");
});

test("at the cap with no top-up left: it pauses as before", async () => {
  const pause = idle("budget_reached");
  state.history = [userMessage("Build my site"), pause];
  state.streams = [{ events: [pause] }];
  const { finishes, calls } = await runWithTopup(async () => 0);
  assert.equal(calls, 1);
  assert.deepEqual(finishes, ["budget_reached"]);
});

test("a chat that paused at its cap long ago isn't topped up when opened again", async () => {
  state.history = [userMessage("Build my site"), idle("budget_reached", 2 * 60 * 60_000)];
  state.sessionStatus = "idle";
  state.streams = [{ events: [], hold: true }];
  const { finishes, calls } = await runWithTopup(async () => 100, true);
  assert.equal(calls, 0);
  assert.deepEqual(finishes, ["budget_reached"]);
});
