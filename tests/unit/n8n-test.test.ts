import assert from "node:assert/strict";
import { test } from "node:test";
import { N8nError, type N8nApi } from "../../src/lib/integrations/n8n-api";
import { testWorkflow } from "../../src/lib/integrations/n8n-test";
import type { N8nWorkflow } from "../../src/lib/integrations/n8n-workflow";

const node = (name: string, type: string) => ({ name, type, typeVersion: 1, parameters: {} });
const link = (to: string) => [{ node: to, type: "main", index: 0 }];

// Form → Tidy → (Slack, Sheet): two branch ends
const WF: N8nWorkflow & { id: string } = {
  id: "w1",
  name: "Leads",
  nodes: [node("Form", "n8n-nodes-base.webhook"), node("Tidy", "n8n-nodes-base.set"), node("Slack", "n8n-nodes-base.slack"), node("Sheet", "n8n-nodes-base.googleSheets")],
  connections: { Form: { main: [link("Tidy")] }, Tidy: { main: [[...link("Slack"), ...link("Sheet")]] } },
};

const out = (json: object) => [{ executionStatus: "success", data: { main: [[{ json }]] } }];

function fakeApi(opts: { old?: boolean; slackFails?: boolean; runningPolls?: number; wf?: N8nWorkflow & { id: string }; secondMissing?: boolean; noRecord?: boolean; runFails?: boolean } = {}) {
  const runs: { id: string; body: { runData: Record<string, unknown>; destinationNode: { nodeName: string } } }[] = [];
  const log: string[] = [];
  let polls = opts.runningPolls ?? 0;
  const executions = new Map<string, object>();
  const created: N8nWorkflow[] = [];
  const api = {
    getWorkflow: async () => opts.wf ?? WF,
    async runWorkflow(workflowId: string, body: (typeof runs)[number]["body"]) {
      if (opts.old) throw new N8nError("not found", 404);
      if (opts.secondMissing && runs.length === 1) throw new N8nError("not found", 404);
      if (opts.runFails) throw new N8nError("n8n is busy", 503);
      runs.push({ id: workflowId, body });
      const id = String(100 + runs.length);
      const ran: Record<string, unknown> = { ...body.runData, Tidy: body.runData.Tidy ?? out({ email: "a@b.test" }) };
      const dest = body.destinationNode.nodeName;
      ran[dest] = dest === "Slack" && opts.slackFails ? [{ executionStatus: "error", error: { message: "channel_not_found" } }] : out({ ok: dest });
      executions.set(id, { id, status: dest === "Slack" && opts.slackFails ? "error" : "success", stoppedAt: "t", data: { resultData: { runData: ran } } });
      return { executionId: id };
    },
    async getExecution(id: string) {
      if (polls-- > 0) return { id, status: "running" };
      return executions.get(id) ?? { id, status: "success", stoppedAt: "t", data: { resultData: { runData: { Form: out({}), Tidy: out({}), Slack: out({}), Sheet: out({}) } } } };
    },
    async createWorkflow(wf: N8nWorkflow) {
      log.push(`create ${wf.name} trigger=${wf.nodes[0].type} path=${String(wf.nodes[0].parameters.path)}`);
      created.push(wf);
      return { ...wf, id: `copy${created.length}` };
    },
    publish: async (id: string) => (log.push(`publish ${id}`), { id }),
    unpublish: async (id: string) => (log.push(`unpublish ${id}`), { id }),
    deleteWorkflow: async (id: string) => (log.push(`delete ${id}`), {}),
    callWebhook: async (path: string, body: unknown) => (log.push(`call ${path} ${JSON.stringify(body)}`), 200),
    listExecutions: async () => ({ data: opts.noRecord ? [] : [{ id: "900" }], nextCursor: null }),
  };
  return { api: api as unknown as N8nApi, runs, log, created };
}

const deps = (f: ReturnType<typeof fakeApi>) => ({ api: f.api, catalog: null, sleep: async () => {}, makePath: () => "baba-test-x" });

test("a test runs to each branch end, the second run reusing the first run's steps", async () => {
  const f = fakeApi();
  const result = await testWorkflow(deps(f), "w1", { email: "a@b.test" });
  assert.equal(result.ok, true);
  assert.equal(result.how, "run");
  assert.deepEqual(result.executionIds, ["101", "102"]);
  assert.deepEqual(f.runs.map((r) => r.body.destinationNode.nodeName), ["Slack", "Sheet"]);
  // First run: only the trigger's test data. Second: also what the first run made
  assert.deepEqual(Object.keys(f.runs[0].body.runData), ["Form"]);
  assert.deepEqual(Object.keys(f.runs[1].body.runData).sort(), ["Form", "Slack", "Tidy"]);
  assert.deepEqual((f.runs[0].body.runData.Form as { data: { main: { json: { body: unknown } }[][] } }[])[0].data.main[0][0].json.body, { email: "a@b.test" });
  assert.match(result.text, /worked/);
  assert.match(result.text, /✓ Slack/);
  assert.match(result.text, /✓ Sheet/);
  // n8n runs up to and including each branch end, and Baba says it ran in parts
  assert.ok(f.runs.every((r) => (r.body.destinationNode as { mode?: string }).mode === "inclusive"));
  assert.match(result.text, /Ran in 2 parts/);
});

test("only the branch ends the chosen trigger leads to are run", async () => {
  const wf = { ...WF, nodes: [...WF.nodes, node("Every Monday", "n8n-nodes-base.scheduleTrigger"), node("Report", "n8n-nodes-base.emailSend")], connections: { ...WF.connections, "Every Monday": { main: [link("Report")] } } };
  const f = fakeApi({ wf });
  await testWorkflow(deps(f), "w1", {}, "Form");
  assert.deepEqual(f.runs.map((r) => r.body.destinationNode.nodeName), ["Slack", "Sheet"]);
});

test("a missing run API part-way through is an error, not a switch to the copy test", async () => {
  const f = fakeApi({ secondMissing: true });
  await assert.rejects(testWorkflow(deps(f), "w1", {}), (e: unknown) => e instanceof N8nError && e.status === 404);
  assert.deepEqual(f.log, []);
});

test("a failing step stops the test there and is reported", async () => {
  const f = fakeApi({ slackFails: true });
  const result = await testWorkflow(deps(f), "w1", { email: "a@b.test" });
  assert.equal(result.ok, false);
  assert.equal(f.runs.length, 1);
  assert.match(result.text, /✗ Slack: channel_not_found/);
  assert.match(result.text, /Didn't run: Sheet/);
});

test("it waits while the run is still going", async () => {
  const f = fakeApi({ runningPolls: 3 });
  const result = await testWorkflow(deps(f), "w1", {});
  assert.equal(result.ok, true);
});

test("an unknown trigger name is refused", async () => {
  await assert.rejects(testWorkflow(deps(fakeApi()), "w1", {}, "Nope"), /no step called "Nope"/);
});

test("older n8n: a temporary copy with a test webhook is run, then switched off and deleted", async () => {
  const f = fakeApi({ old: true });
  const result = await testWorkflow(deps(f), "w1", { email: "a@b.test" });
  assert.equal(result.how, "copy");
  assert.equal(result.ok, true);
  assert.deepEqual(f.log, [
    "create [Baba test] Leads trigger=n8n-nodes-base.webhook path=baba-test-x",
    "publish copy1",
    'call baba-test-x {"email":"a@b.test"}',
    "unpublish copy1",
    "delete copy1",
  ]);
  assert.match(result.text, /temporary copy/);
});

test("older n8n: the copy is deleted even when the test call fails", async () => {
  const f = fakeApi({ old: true });
  (f.api as unknown as { callWebhook: () => Promise<number> }).callWebhook = async () => 404;
  await assert.rejects(testWorkflow(deps(f), "w1", {}), /refused the test call/);
  assert.deepEqual(f.log.slice(-2), ["unpublish copy1", "delete copy1"]);
});

test("older n8n: a copy that n8n records no run for says so, and is still deleted", async () => {
  const f = fakeApi({ old: true, noRecord: true });
  const result = await testWorkflow(deps(f), "w1", {});
  assert.equal(result.ok, false);
  assert.match(result.text, /recorded no run/);
  assert.deepEqual(f.log.slice(-2), ["unpublish copy1", "delete copy1"]);
});

test("safe test: a copy with stand-ins is run, reported and deleted; the real workflow never runs", async () => {
  const f = fakeApi();
  const result = await testWorkflow(deps(f), "w1", { email: "a@b.test" }, undefined, { safe: true });
  assert.equal(result.safe, true);
  assert.equal(result.how, "run");
  assert.ok(f.runs.length === 2 && f.runs.every((r) => r.id === "copy1"));
  assert.equal(f.created[0].name, "[Baba safe test] Leads");
  assert.deepEqual(f.created[0].nodes.map((n) => n.type), ["n8n-nodes-base.webhook", "n8n-nodes-base.set", "n8n-nodes-base.set", "n8n-nodes-base.set"]);
  assert.deepEqual(f.log.filter((l) => !l.startsWith("create")), ["delete copy1"]);
  assert.match(result.text, /^Safe test: nothing was sent\./);
  assert.match(result.text, /Stand-ins for: Slack "Slack", Google Sheets "Sheet"/);
  assert.match(result.text, /What would have been sent:\n- Slack "Slack" would have sent: ok: Slack\n- Google Sheets "Sheet" would have sent: ok: Sheet/);
  assert.match(result.text, /✓ Tidy/);
});

test("safe test: the copy is deleted even when the run fails", async () => {
  const f = fakeApi({ runFails: true });
  await assert.rejects(testWorkflow(deps(f), "w1", {}, undefined, { safe: true }), /busy/);
  assert.deepEqual(f.log.slice(-1), ["delete copy1"]);
});

test("safe test on older n8n: the safe copy is tested through a test webhook; both copies are deleted", async () => {
  const f = fakeApi({ old: true });
  const result = await testWorkflow(deps(f), "w1", { email: "a@b.test" }, undefined, { safe: true });
  assert.equal(result.how, "copy");
  assert.equal(result.safe, true);
  assert.equal(f.created.length, 2);
  // The webhook copy is made from the safe copy, so its sending steps are stand-ins too
  assert.ok(f.created[1].nodes.slice(2).every((n) => n.type === "n8n-nodes-base.set"));
  assert.deepEqual(f.log.filter((l) => l.startsWith("delete")).sort(), ["delete copy1", "delete copy2"]);
  assert.match(result.text, /^Safe test: nothing was sent/);
  assert.match(result.text, /- Slack "Slack" would have sent: /);
  assert.doesNotMatch(result.text, /didn't run/);
});

test("safe test of a workflow that sends nothing says so", async () => {
  const wf = { ...WF, nodes: WF.nodes.slice(0, 2), connections: { Form: { main: [link("Tidy")] } } };
  const result = await testWorkflow(deps(fakeApi({ wf })), "w1", {}, undefined, { safe: true });
  assert.match(result.text, /Nothing in this workflow sends or changes anything/);
});
