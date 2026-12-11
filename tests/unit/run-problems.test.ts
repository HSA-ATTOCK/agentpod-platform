import assert from "node:assert/strict";
import { test } from "node:test";
import { createProblemFinder, createProblemLog, finishedThread, type RunEvent } from "../../src/lib/baba/run-problems";

const at = "2026-12-08T10:00:00.000Z";

function run(events: RunEvent[], finder = createProblemFinder()) {
  return events.flatMap((event) => finder(event));
}

test("a website the agent couldn't open is reported, with the address kept out of the grouped message", () => {
  const problems = run([
    { id: "tu1", type: "agent.tool_use", name: "web_fetch", input: { url: "https://example.com/menu" }, processed_at: at },
    { id: "tr1", type: "agent.tool_result", tool_use_id: "tu1", is_error: true, content: [{ type: "text", text: "Failed to fetch https://example.com/menu: 403 Forbidden" }], processed_at: at },
  ]);
  assert.equal(problems.length, 1);
  const [p] = problems;
  assert.equal(p.id, "tr1");
  assert.equal(p.agent, "Baba");
  assert.equal(p.name, "A tool failed: web_fetch");
  assert.equal(p.message, "Failed to fetch (web address): 403 Forbidden");
  assert.equal(p.extra["Web address"], "https://example.com/menu");
  assert.equal(p.at, Date.parse(at));
});

test("tools that worked, and approvals a person declined, are not problems", () => {
  const problems = run([
    { id: "tu1", type: "agent.tool_use", name: "web_search", input: { query: "cafes" } },
    { id: "tr1", type: "agent.tool_result", tool_use_id: "tu1", is_error: false, content: [] },
    { id: "cu1", type: "agent.custom_tool_use", name: "gmail_send", input: { to: "someone" } },
    { id: "cr1", type: "user.custom_tool_result", custom_tool_use_id: "cu1", is_error: true, content: [{ type: "text", text: "The user declined this action. Don't retry it unless they ask." }] },
  ]);
  assert.deepEqual(problems, []);
});

test("a connected-app tool that failed on Baba's server is reported without its input (it can hold business data)", () => {
  const [p] = run([
    { id: "cu1", type: "agent.custom_tool_use", name: "xero_report", input: { secret: "figures" } },
    { id: "cr1", type: "user.custom_tool_result", custom_tool_use_id: "cu1", is_error: true, content: [{ type: "text", text: "xero_report failed on Baba's server: token expired" }] },
  ]);
  assert.equal(p.name, "A tool failed: xero_report");
  assert.equal(p.extra["Tool input"], undefined);
  assert.match(p.message, /token expired/);
});

test("MCP tools name their server; a specialist's own thread names the specialist", () => {
  const [mcp] = run([
    { id: "m1", type: "agent.mcp_tool_use", name: "search_contacts", mcp_server_name: "crm", input: {} },
    { id: "m2", type: "agent.mcp_tool_result", mcp_tool_use_id: "m1", is_error: true, content: [{ type: "text", text: "unauthorised" }] },
  ]);
  assert.equal(mcp.extra.Tool, "search_contacts (from crm)");

  const [own] = run(
    [
      { id: "b1", type: "agent.tool_use", name: "bash", input: { command: "npm run build" }, session_thread_id: "sthr_1" },
      { id: "b2", type: "agent.tool_result", tool_use_id: "b1", is_error: true, content: [{ type: "text", text: "exit code 1" }] },
    ],
    createProblemFinder("Website Builder", "Website Builder"),
  );
  assert.equal(own.agent, "Website Builder");
  assert.equal(own.extra.Command, "npm run build");
});

test("a specialist's calls seen in Baba's stream are put down to that specialist", () => {
  const [p] = run([
    { type: "session.thread_created", session_thread_id: "sthr_9", agent_name: "Research Analyst" },
    { id: "t1", type: "agent.tool_use", name: "web_fetch", input: { url: "https://a.test" }, session_thread_id: "sthr_9" },
    { id: "t2", type: "agent.tool_result", tool_use_id: "t1", is_error: true, content: [] },
  ]);
  assert.equal(p.agent, "Research Analyst");
  assert.equal(p.message, "The tool reported an error without saying why.");
});

test("Claude's own errors are reported, with whether it retried", () => {
  const [p] = run([
    { id: "e1", type: "session.error", processed_at: at, error: { type: "model_overloaded_error", message: "Overloaded", retry_status: { type: "retrying" } } },
  ]);
  assert.equal(p.name, "Claude error: model_overloaded_error");
  assert.equal(p.extra.Retry, "Claude is retrying it by itself");
});

test("a specialist's thread counts as finished only when it isn't waiting", () => {
  assert.deepEqual(finishedThread({ type: "session.thread_status_idle", session_thread_id: "s", agent_name: "Writer", stop_reason: { type: "end_turn" } }), { threadId: "s", agent: "Writer" });
  assert.equal(finishedThread({ type: "session.thread_status_idle", session_thread_id: "s", stop_reason: { type: "requires_action" } }), null);
  assert.equal(finishedThread({ type: "session.status_idle", stop_reason: { type: "end_turn" } }), null);
});

test("each problem is reported once, and old ones (an old chat opened again) not at all", () => {
  let now = Date.parse(at);
  const log = createProblemLog({ maxAgeMs: 60_000, maxSize: 2, now: () => now });
  assert.equal(log.take({ id: "a", at: now }), true);
  assert.equal(log.take({ id: "a", at: now }), false);
  now += 120_000;
  assert.equal(log.take({ id: "b", at: Date.parse(at) }), false, "too old");
  assert.equal(log.take({ id: "c" }), true, "no time: reported");
  log.take({ id: "d" });
  assert.equal(log.take({ id: "a", at: now }), true, "forgotten once the log is full");
});

test("a command that ends by counting matches (grep -c) and counts 0 is an answer, not a failed step", () => {
  // grep -c prints 0 and exits 1 when nothing matches, so bash reports the step as failed (Admin → Errors, 2026-12-10)
  const bash = (id: string, command: string, output: string) => [
    { id: `${id}u`, type: "agent.tool_use", name: "bash", input: { command } },
    { id: `${id}r`, type: "agent.tool_result", tool_use_id: `${id}u`, is_error: true, content: [{ type: "text", text: output }] },
  ];
  const problems = run([
    ...bash("a", "cd /tmp/baba-work/qa && sleep 5; tail -5 imgs.log; grep -c BROKEN imgs.log", "0"),
    ...bash("b", "node dbg3.mjs; grep -c 'In short: Stanza Cleans in JLT' out/areas/jlt/index.html", "H1: Deep cleaning in JLT\nH2: Prices\n0"),
    ...bash("c", "grep '^ - ' site-check.log | sort | uniq -c; echo ---IMGS; grep -ci broken imgs.log\n", "109 problem(s) found\n---IMGS\n0\n"),
    ...bash("d", "grep --count BROKEN imgs.log", "0"),
    ...bash("e", "node check.mjs 2>&1 | tail -3; grep -c 'a;b|c' out/index.html 2>&1", "OK\n0"),
    // The two commands exactly as the QA Reviewer ran them (a background run in brackets, quotes with spaces)
    ...bash(
      "f",
      "cd /tmp/baba-work/qa-stanzacleans && (nohup node imgs.mjs http://127.0.0.1:3000/__baba_base__ > imgs.log 2>&1 &); sleep 200; tail -5 imgs.log; grep -c BROKEN imgs.log",
      "0",
    ),
    ...bash(
      "g",
      "cd /tmp/baba-work/qa-stanzacleans && grep '^ - ' site-check.log | sed 's/http[^ ]*//' | sort | uniq -c; grep -c '^OK' site-check.log; grep -c '^PROBLEMS' site-check.log; tail -3 site-check.log | cut -c1-200; echo ---IMGS; cat imgs.log | tail -5; grep -c BROKEN imgs.log",
      "109 - image doesn't load: (web address)\n0\n1\n109 problem(s) found\n---IMGS\n0",
    ),
  ]);
  assert.deepEqual(problems, []);

  // Still problems: grep couldn't read the file, a count that wasn't the last command, a real failure after it
  const real = run([
    ...bash("e", "grep -c BROKEN imgs.log", "grep: imgs.log: No such file or directory"),
    ...bash("f", "grep -c BROKEN imgs.log; npm run build", "0\nBuild failed\n0"),
    ...bash("g", "grep -c BROKEN imgs.log && echo done", "0"),
    ...bash("h", "grep BROKEN imgs.log", "0"),
  ]);
  assert.deepEqual(real.map((p) => p.extra.Command), ["grep -c BROKEN imgs.log", "grep -c BROKEN imgs.log; npm run build", "grep -c BROKEN imgs.log && echo done", "grep BROKEN imgs.log"]);
});
