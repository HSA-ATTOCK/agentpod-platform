import assert from "node:assert/strict";
import { test } from "node:test";
import { safeCopy, wouldHaveSent } from "../../src/lib/integrations/n8n-safe";
import type { N8nNode, N8nWorkflow } from "../../src/lib/integrations/n8n-workflow";

const node = (name: string, type: string, parameters: Record<string, unknown> = {}, extra: Partial<N8nNode> = {}): N8nNode => ({ id: `id-${name}`, name, type, typeVersion: 1, position: [0, 0], parameters, ...extra });
const main = (...pairs: [string, string][]) => {
  const c: N8nWorkflow["connections"] = {};
  for (const [from, to] of pairs) (c[from] ??= { main: [[]] }).main[0]!.push({ node: to, type: "main", index: 0 });
  return c;
};

const lead: N8nWorkflow = {
  id: "wf1",
  name: "Leads",
  nodes: [
    node("Form", "n8n-nodes-base.webhook", { path: "lead", httpMethod: "POST" }),
    node("Tidy", "n8n-nodes-base.set", { assignments: {} }),
    node("Check", "n8n-nodes-base.if", {}),
    node("Look up", "n8n-nodes-base.googleSheets", { operation: "read", sheetName: "Leads" }, { credentials: { googleSheetsOAuth2Api: { id: "c1" } } }),
    node("Fetch page", "n8n-nodes-base.httpRequest", { url: "https://example.com" }),
    node("Post it", "n8n-nodes-base.httpRequest", { method: "POST", url: "https://hooks.example.com", jsonBody: "={{ $json.body }}" }),
    node("Tell sales", "n8n-nodes-base.slack", { channel: "#sales", text: "=New lead: {{ $json.name }}", otherOptions: { mrkdwn: true, nested: { deep: "x" } } }, { credentials: { slackApi: { id: "c2" } } }),
    node("Add row", "n8n-nodes-base.googleSheets", { operation: "append", sheetName: "Leads" }),
    node("Wait a day", "n8n-nodes-base.wait", { amount: 1, unit: "days" }),
    node("Note", "n8n-nodes-base.stickyNote", { content: "hi" }),
  ],
  connections: main(["Form", "Tidy"], ["Tidy", "Check"], ["Check", "Look up"], ["Look up", "Fetch page"], ["Fetch page", "Post it"], ["Post it", "Tell sales"], ["Tell sales", "Add row"], ["Add row", "Wait a day"]),
  settings: { executionOrder: "v1", errorWorkflow: "err-1", timezone: "Europe/London" },
  active: true,
};

test("steps that send or change things become stand-ins; triggers, logic and reads keep running", () => {
  const { workflow, standIns } = safeCopy(lead, null);
  assert.deepEqual(standIns.map((s) => s.name), ["Post it", "Tell sales", "Add row", "Wait a day"]);
  assert.equal(standIns.find((s) => s.name === "Tell sales")!.app, "Slack");
  assert.equal(standIns.find((s) => s.name === "Add row")!.app, "Google Sheets (append)");
  const byName = new Map(workflow.nodes.map((n) => [n.name, n]));
  for (const keep of ["Form", "Tidy", "Check", "Look up", "Fetch page", "Note"]) assert.deepEqual(byName.get(keep), lead.nodes.find((n) => n.name === keep), keep);
  const slack = byName.get("Tell sales")!;
  assert.equal(slack.type, "n8n-nodes-base.set");
  assert.equal(slack.id, "id-Tell sales");
  assert.equal(slack.credentials, undefined);
  const fields = Object.fromEntries((slack.parameters.assignments as { assignments: { name: string; value: string }[] }).assignments.map((a) => [a.name, a.value]));
  assert.equal(fields.would_send_with, "Slack");
  assert.equal(fields.channel, "#sales");
  assert.equal(fields.text, "=New lead: {{ $json.name }}");
  assert.equal(fields["otherOptions.mrkdwn"], "true");
  assert.equal(fields["otherOptions.nested.deep"], "x");
  // Links between steps are unchanged, the copy is renamed, switched off, and can't call an error workflow
  assert.deepEqual(workflow.connections, lead.connections);
  assert.match(workflow.name, /^\[Baba safe test\] Leads$/);
  assert.equal(workflow.active, undefined);
  assert.equal(workflow.id, undefined);
  assert.equal(workflow.settings?.errorWorkflow, undefined);
  assert.equal(workflow.settings?.timezone, "Europe/London");
  // The original is untouched
  assert.equal(lead.nodes.find((n) => n.name === "Tell sales")!.type, "n8n-nodes-base.slack");
});

test("unknown operations are treated as sending; reads by operation name are kept", () => {
  const wf: N8nWorkflow = {
    name: "Ops",
    nodes: [
      node("Start", "n8n-nodes-base.manualTrigger"),
      node("No op given", "n8n-nodes-base.hubspot", {}),
      node("Get deal", "n8n-nodes-base.hubspot", { operation: "get" }),
      node("All deals", "n8n-nodes-base.hubspot", { operation: "getAll" }),
      node("Search", "n8n-nodes-base.hubspot", { operation: "search" }),
      node("Delete", "n8n-nodes-base.hubspot", { operation: "delete" }),
      node("Run other", "n8n-nodes-base.executeWorkflow", {}),
      node("Old get", "n8n-nodes-base.httpRequest", { requestMethod: "GET", url: "x" }, { typeVersion: 1 }),
      node("Old post", "n8n-nodes-base.httpRequest", { requestMethod: "POST", url: "x" }, { typeVersion: 1 }),
      node("Code", "n8n-nodes-base.code", { jsCode: "return items" }),
      node("Off", "n8n-nodes-base.slack", {}, { disabled: true }),
    ],
    connections: main(["Start", "No op given"]),
  };
  const names = safeCopy(wf, null).standIns.map((s) => s.name);
  assert.deepEqual(names, ["No op given", "Delete", "Run other", "Old post"]);
});

test("AI agent tools that act are removed; the model and safe tools stay", () => {
  const wf: N8nWorkflow = {
    name: "Agent",
    nodes: [
      node("Chat", "@n8n/n8n-nodes-langchain.chatTrigger"),
      node("Agent", "@n8n/n8n-nodes-langchain.agent", { text: "hi" }),
      node("Model", "@n8n/n8n-nodes-langchain.lmChatAnthropic"),
      node("Send email", "n8n-nodes-base.gmailTool", { operation: "send" }),
      node("Calc", "@n8n/n8n-nodes-langchain.toolCalculator"),
      node("Reply", "n8n-nodes-base.slack", { text: "={{ $json.output }}" }),
    ],
    connections: {
      ...main(["Chat", "Agent"], ["Agent", "Reply"]),
      Model: { ai_languageModel: [[{ node: "Agent", type: "ai_languageModel", index: 0 }]] },
      "Send email": { ai_tool: [[{ node: "Agent", type: "ai_tool", index: 0 }]] },
      Calc: { ai_tool: [[{ node: "Agent", type: "ai_tool", index: 0 }]] },
    },
  };
  const { workflow, standIns, removed } = safeCopy(wf, null);
  assert.deepEqual(standIns.map((s) => s.name), ["Reply"]);
  assert.deepEqual(removed.map((s) => s.name), ["Send email"]);
  assert.ok(!workflow.nodes.some((n) => n.name === "Send email"));
  assert.equal(workflow.connections["Send email"], undefined);
  assert.ok(workflow.nodes.some((n) => n.name === "Model") && workflow.nodes.some((n) => n.name === "Calc"));
  assert.equal(workflow.nodes.find((n) => n.name === "Agent")!.type, "@n8n/n8n-nodes-langchain.agent");
});

test("a trigger from the catalog is never replaced, even with an app-like type", () => {
  const wf: N8nWorkflow = { name: "T", nodes: [node("New mail", "n8n-nodes-base.gmail", { operation: "send" })], connections: {} };
  const catalog = new Map([["n8n-nodes-base.gmail", { type: "n8n-nodes-base.gmail", displayName: "Gmail", description: "", versions: [1], trigger: true, credentials: [] }]]);
  assert.deepEqual(safeCopy(wf, catalog).standIns, []);
  assert.deepEqual(safeCopy(wf, null).standIns.map((s) => s.app), ["Gmail (send)"]);
  // The catalog's display name is used when it knows the node
  const cat2 = new Map([["n8n-nodes-base.gmail", { ...catalog.get("n8n-nodes-base.gmail")!, displayName: "Gmail Pro", trigger: false }]]);
  assert.deepEqual(safeCopy(wf, cat2).standIns.map((s) => s.app), ["Gmail Pro (send)"]);
});

test("stand-in fields: long lists are capped, empty values skipped", () => {
  const params: Record<string, unknown> = { empty: "", nothing: null, list: [1, 2], flag: false };
  for (let i = 0; i < 40; i++) params[`f${i}`] = `v${i}`;
  const wf: N8nWorkflow = { name: "Big", nodes: [node("Start", "n8n-nodes-base.manualTrigger"), node("Send", "n8n-nodes-base.emailSend", params)], connections: main(["Start", "Send"]) };
  const fields = (safeCopy(wf, null).workflow.nodes[1].parameters.assignments as { assignments: { id: string; name: string; value: string }[] }).assignments;
  assert.ok(fields.length <= 26);
  const map = Object.fromEntries(fields.map((f) => [f.name, f.value]));
  assert.equal(map.empty, undefined);
  assert.equal(map.nothing, undefined);
  assert.equal(map.list, "[1,2]");
  assert.equal(map.flag, "false");
  assert.equal(map.would_send_with, "Email Send");
  assert.equal(new Set(fields.map((f) => f.id)).size, fields.length);
});

test("what would have been sent, read from the run", () => {
  const standIns = [
    { name: "Tell sales", app: "Slack" },
    { name: "Add row", app: "Google Sheets (append)" },
  ];
  const runData = {
    "Tell sales": [{ data: { main: [[{ json: { would_send_with: "Slack", channel: "#sales", text: "New lead: Ann" } }, { json: { would_send_with: "Slack", channel: "#sales", text: "New lead: Bob" } }, { json: { text: "third" } }]] } }],
  };
  const lines = wouldHaveSent(runData, standIns);
  assert.equal(lines[0], 'Slack "Tell sales" would have sent 3 times, e.g.: channel: #sales · text: New lead: Ann | channel: #sales · text: New lead: Bob');
  assert.equal(lines[1], 'Google Sheets (append) "Add row" didn\'t run (the test didn\'t reach it).');
  const long = wouldHaveSent({ X: [{ data: { main: [[{ json: { text: "a".repeat(900) } }]] } }] }, [{ name: "X", app: "Gmail" }]);
  assert.ok(long[0].length < 400);
  assert.match(long[0], /^Gmail "X" would have sent: text: a+…$/);
});
