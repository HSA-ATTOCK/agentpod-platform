import assert from "node:assert/strict";
import { test } from "node:test";
import { explainWorkflow, workflowChanges } from "../../src/lib/integrations/n8n-changes";
import { buildCatalog, type N8nWorkflow } from "../../src/lib/integrations/n8n-workflow";

const n = (name: string, type: string, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ id: `id-${name}`, name, type, typeVersion: 1, parameters, ...extra });
const to = (...names: string[]) => [names.map((node) => ({ node, type: "main", index: 0 }))];

const BEFORE: N8nWorkflow = {
  name: "Leads",
  nodes: [
    n("Form", "n8n-nodes-base.webhook", { path: "lead" }),
    n("Tidy", "n8n-nodes-base.set"),
    n("Tell sales", "n8n-nodes-base.slack", { channel: "#wrong", text: "New lead" }, { credentials: { slackApi: { id: "1", name: "Slack bot" } } }),
    n("Old step", "n8n-nodes-base.noOp"),
  ],
  connections: { Form: { main: to("Tidy") }, Tidy: { main: to("Tell sales", "Old step") } },
  settings: { executionOrder: "v1" },
};

test("changes: steps added, removed and renamed, parameters, logins, links and settings, in plain lines", () => {
  const after: N8nWorkflow = {
    name: "Leads to Slack",
    nodes: [
      n("Form", "n8n-nodes-base.webhook", { path: "lead" }),
      { ...n("Clean up", "n8n-nodes-base.set"), id: "id-Tidy" },
      n("Tell sales", "n8n-nodes-base.slack", { channel: "#sales", text: "New lead", extra: { deep: true } }, { credentials: { slackApi: { id: "2", name: "Slack team" } }, typeVersion: 2 }),
      n("Add to sheet", "n8n-nodes-base.googleSheets", { operation: "append" }),
    ],
    connections: { Form: { main: to("Clean up") }, "Clean up": { main: to("Tell sales", "Add to sheet") } },
    settings: { executionOrder: "v1", timezone: "Europe/London" },
  };
  const lines = workflowChanges(BEFORE, after);
  assert.deepEqual(lines, [
    'Name: "Leads" → "Leads to Slack"',
    'Renamed step "Tidy" → "Clean up"',
    'Added step "Add to sheet" (googleSheets)',
    'Removed step "Old step" (noOp)',
    '"Tell sales": channel: "#wrong" → "#sales"',
    '"Tell sales": extra: (none) → {"deep":true}',
    '"Tell sales": version 1 → 2',
    '"Tell sales": login slackApi: Slack bot → Slack team',
    'New link: "Clean up" → "Add to sheet"',
    'Removed link: "Clean up" → "Old step"',
    'Settings: timezone: (none) → "Europe/London"',
  ]);
  assert.deepEqual(workflowChanges(BEFORE, structuredClone(BEFORE)), []);
  // The same settings written in another order, and a sticky note added, are no change
  const same = structuredClone(BEFORE);
  const base = structuredClone(BEFORE);
  base.nodes[1].parameters = { options: { a: 1, b: [{ x: 1, y: 2 }] } };
  same.nodes[1].parameters = { options: { b: [{ y: 2, x: 1 }], a: 1 } };
  same.nodes[2].parameters = { text: "New lead", channel: "#wrong" };
  same.nodes.push(n("Note", "n8n-nodes-base.stickyNote", { content: "hi" }));
  assert.deepEqual(workflowChanges(base, same), []);
  // A step swapped for another kind of step, keeping its name
  const swapped = structuredClone(BEFORE);
  swapped.nodes[3].type = "n8n-nodes-base.set";
  assert.deepEqual(workflowChanges(BEFORE, swapped), ['"Old step": type noOp → set']);
});

test("changes: long values are cut, a switched-off step is named, and the list stops at 25 lines", () => {
  const after = structuredClone(BEFORE);
  after.nodes[2].parameters.text = "x".repeat(300);
  after.nodes[3].disabled = true;
  const lines = workflowChanges(BEFORE, after);
  assert.ok(lines[0].startsWith('"Tell sales": text: "New lead" → "xxx'));
  assert.ok(lines[0].length < 160);
  assert.ok(lines.includes('"Old step": switched off'));
  const many = structuredClone(BEFORE);
  many.nodes.push(...Array.from({ length: 40 }, (_, i) => n(`S${i}`, "n8n-nodes-base.noOp")));
  const capped = workflowChanges(BEFORE, many);
  assert.equal(capped.length, 26);
  assert.equal(capped[25], "…and 15 more changes");
});

const CATALOG = buildCatalog([
  { name: "n8n-nodes-base.webhook", displayName: "Webhook", version: 2, group: ["trigger"] },
  { name: "n8n-nodes-base.set", displayName: "Edit Fields (Set)", version: 3 },
  { name: "n8n-nodes-base.if", displayName: "If", version: 2 },
  { name: "n8n-nodes-base.slack", displayName: "Slack", version: 2 },
  { name: "n8n-nodes-base.googleSheets", displayName: "Google Sheets", version: 4 },
]);

test("explain: the steps in order from the trigger, branches named, as a tree, with the logins it uses", () => {
  const wf: N8nWorkflow = {
    name: "Leads",
    nodes: [
      n("Form", "n8n-nodes-base.webhook", { path: "lead", httpMethod: "POST" }),
      n("Has email?", "n8n-nodes-base.if"),
      n("Tell sales", "n8n-nodes-base.slack", {}, { credentials: { slackApi: { id: "1", name: "Slack bot" } } }),
      n("Add to sheet", "n8n-nodes-base.googleSheets", {}, { credentials: { googleSheetsOAuth2Api: { id: "2", name: "Google" } } }),
      n("Note", "n8n-nodes-base.stickyNote", { content: "hi" }),
      n("Unused", "n8n-nodes-base.set"),
    ],
    connections: { Form: { main: to("Has email?") }, "Has email?": { main: [[{ node: "Tell sales", type: "main", index: 0 }], [{ node: "Add to sheet", type: "main", index: 0 }]] } },
  };
  const text = explainWorkflow(wf, CATALOG);
  assert.equal(
    text,
    [
      'Workflow "Leads": 5 steps.',
      "Starts with: Form (Webhook: POST /webhook/lead)",
      "",
      "Form (Webhook)",
      "└─ Has email? (If)",
      "   ├─ [true] Tell sales (Slack)",
      "   └─ [false] Add to sheet (Google Sheets)",
      "",
      "Not linked to anything (never runs): Unused",
      "Logins used: Slack bot (slackApi), Google (googleSheetsOAuth2Api)",
    ].join("\n"),
  );
});

test("explain: a step reached twice is shown once, then referred to; loops don't go on forever", () => {
  const wf: N8nWorkflow = {
    name: "Loop",
    nodes: [n("Start", "n8n-nodes-base.webhook"), n("A", "n8n-nodes-base.set"), n("B", "n8n-nodes-base.set")],
    connections: { Start: { main: to("A", "B") }, A: { main: to("B") }, B: { main: to("A") } },
  };
  const text = explainWorkflow(wf, null);
  assert.match(text, /Start \(webhook\)\n├─ A \(set\)\n│  └─ B \(set\)\n│     └─ A \(see above\)\n└─ B \(see above\)/);
});
