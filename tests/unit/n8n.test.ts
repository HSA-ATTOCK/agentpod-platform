import assert from "node:assert/strict";
import { test } from "node:test";
import { n8nTools, N8N_RULES } from "../../baba/n8n-tools.mjs";
import {
  cleanN8nKey,
  credentialFields,
  N8N_CARD_TOOLS,
  N8N_LONG_RUNNING,
  N8N_NEEDS_APPROVAL,
  N8N_TOOL_NAMES,
  n8nApprovalSummary,
  n8nNeedsApproval,
  n8nPrecheck,
  workflowFrom,
} from "../../src/lib/integrations/n8n";
import { trustOffer } from "../../src/lib/baba/trusted-actions";

const wf = {
  name: "Leads to Slack",
  nodes: [
    { name: "Webhook", type: "n8n-nodes-base.webhook", typeVersion: 2, parameters: {} },
    { name: "Tell sales", type: "n8n-nodes-base.slack", typeVersion: 2.2, parameters: {} },
  ],
  connections: {},
};

test("every n8n tool Baba has is answered on the server, and every change waits for approval", () => {
  const names = (n8nTools as { name: string }[]).map((t) => t.name);
  for (const name of names) assert.ok(N8N_TOOL_NAMES.has(name) || N8N_CARD_TOOLS.has(name), `${name} isn't handled`);
  for (const name of N8N_TOOL_NAMES) assert.ok(names.includes(name), `${name} isn't offered to Baba`);
  assert.deepEqual([...N8N_NEEDS_APPROVAL].sort(), ["n8n_delete", "n8n_publish", "n8n_save", "n8n_test"]);
  for (const name of ["n8n_status", "n8n_nodes", "n8n_read", "n8n_check"]) assert.ok(!N8N_NEEDS_APPROVAL.has(name));
  assert.ok(N8N_LONG_RUNNING.has("n8n_test"));
  // Never something the workspace can let run without asking
  for (const name of N8N_NEEDS_APPROVAL) assert.equal(trustOffer(name, { workflow_id: "w1" }), null);
  // Listing earlier versions is free; putting one back waits for an OK, and is never trusted either
  assert.equal(n8nNeedsApproval("n8n_versions", { action: "list", workflow_id: "w1" }), false);
  assert.equal(n8nNeedsApproval("n8n_versions", { action: "restore", workflow_id: "w1", version_id: "v" }), true);
  assert.equal(trustOffer("n8n_versions", { action: "restore", workflow_id: "w1", version_id: "v" }), null);
  assert.equal(n8nNeedsApproval("n8n_read", {}), false);
  // Website forms: linking waits for an OK (visitors' messages go to n8n); status and stopping don't
  assert.equal(n8nNeedsApproval("n8n_site_form", { action: "link", site_id: "s", workflow_id: "w" }), true);
  assert.equal(n8nNeedsApproval("n8n_site_form", { action: "status" }), false);
  assert.equal(n8nNeedsApproval("n8n_site_form", { action: "unlink", site_id: "s" }), false);
  assert.equal(trustOffer("n8n_site_form", { action: "link", site_id: "s", workflow_id: "w" }), null);
});

test("Baba's instructions: plan, ask, build, check, test, then switch on only after a yes", () => {
  for (const step of ["UNDERSTAND", "PLAN", "LOGINS", "BUILD", "n8n_check", "TEST", "REPORT", "n8n_publish only after"]) assert.ok(N8N_RULES.includes(step), step);
  assert.match(N8N_RULES, /NEVER ask for the API key/);
  assert.match(N8N_RULES, /At most 3 fix-and-test rounds/);
  for (const part of ["FIXING", "CHANGING", "EXPLAINING", "UNDO", "IDEAS", "safe: true", "WEBSITE FORMS", "n8n_site_form", "n8n_versions"]) assert.ok(N8N_RULES.includes(part), part);
});

test("the approval card says what will happen, in plain words", () => {
  assert.match(n8nApprovalSummary("n8n_save", { workflow: wf }), /Create in your n8n the workflow "Leads to Slack": Webhook → Tell sales\. It's saved switched off/);
  assert.match(n8nApprovalSummary("n8n_save", { workflow: JSON.stringify(wf), workflow_id: "w9" }), /Replace workflow w9 in your n8n with "Leads to Slack".*next runs/);
  const testText = n8nApprovalSummary("n8n_test", { workflow_id: "w9", sample: { email: "me@shop.test" } });
  assert.match(testText, /Test-run workflow w9 once.*"email":"me@shop\.test"/);
  assert.match(testText, /really run/);
  const safeText = n8nApprovalSummary("n8n_test", { workflow_id: "w9", sample: {}, safe: true });
  assert.match(safeText, /^Safe test of workflow w9/);
  assert.match(safeText, /Nothing is sent/);
  assert.doesNotMatch(safeText, /really run/);
  assert.match(n8nApprovalSummary("n8n_publish", { workflow_id: "w9" }), /Switch on workflow w9.*runs by itself/);
  assert.match(n8nApprovalSummary("n8n_publish", { workflow_id: "w9", on: false }), /Switch off workflow w9/);
  assert.match(n8nApprovalSummary("n8n_delete", { workflow_id: "w9" }), /Delete workflow w9/);
  // Long workflows are shortened on the card
  const big = { ...wf, nodes: Array.from({ length: 20 }, (_, i) => ({ name: `Step ${i}`, type: "x", typeVersion: 1, parameters: {} })) };
  assert.match(n8nApprovalSummary("n8n_save", { workflow: big }), /Step 11 → … \(20 steps\)/);
});

test("what can't work is sent back before anyone is asked", () => {
  assert.match(n8nPrecheck("n8n_test", {}) ?? "", /workflow_id/);
  assert.match(n8nPrecheck("n8n_test", { workflow_id: "w9", safe: "yes" }) ?? "", /safe.*true or false/);
  assert.equal(n8nPrecheck("n8n_test", { workflow_id: "w9", safe: true }), null);
  assert.match(n8nPrecheck("n8n_site_form", {}) ?? "", /action/);
  assert.match(n8nPrecheck("n8n_site_form", { action: "link", site_id: "s" }) ?? "", /workflow_id/);
  assert.match(n8nPrecheck("n8n_site_form", { action: "unlink" }) ?? "", /site_id/);
  assert.equal(n8nPrecheck("n8n_site_form", { action: "status" }), null);
  assert.match(n8nApprovalSummary("n8n_site_form", { action: "link", site_id: "s1", workflow_id: "w9" }), /form message from website s1 to workflow w9/);
  assert.match(n8nPrecheck("n8n_publish", {}) ?? "", /workflow_id/);
  assert.match(n8nPrecheck("n8n_versions", { action: "list" }) ?? "", /workflow_id/);
  assert.match(n8nPrecheck("n8n_versions", { action: "restore", workflow_id: "w1" }) ?? "", /version_id/);
  assert.equal(n8nPrecheck("n8n_versions", { action: "list", workflow_id: "w1" }), null);
  assert.match(n8nPrecheck("n8n_save", { workflow: "not json" }) ?? "", /object/);
  assert.match(n8nPrecheck("n8n_save", {}) ?? "", /object/);
  assert.match(n8nPrecheck("n8n_test", { workflow_id: "w1", sample: "hello" }) ?? "", /sample/);
  assert.equal(n8nPrecheck("n8n_test", { workflow_id: "w1", sample: [{ a: 1 }] }), null);
  assert.equal(n8nPrecheck("n8n_save", { workflow: wf }), null);
  assert.equal(workflowFrom({ workflow: [1, 2] }), null);
  assert.deepEqual(workflowFrom({ workflow: { name: "x" } })?.nodes, []);
});

test("the key looks like an n8n key", () => {
  assert.equal(cleanN8nKey("  eyJhbGciOiJIUzI1NiJ9.abc.def  "), "eyJhbGciOiJIUzI1NiJ9.abc.def");
  assert.throws(() => cleanN8nKey("short"), /n8n API key/);
  assert.throws(() => cleanN8nKey("has a space in the middle of it ok"), /n8n API key/);
});

test("the login form: secret fields hidden, choices as a list, sign-in (OAuth) types sent to n8n", () => {
  const form = credentialFields({
    type: "object",
    properties: { apiKey: { type: "string" }, domain: { type: "string", description: "Your Acme subdomain" }, region: { type: "string", enum: ["eu", "us"] }, sandbox: { type: "boolean" }, port: { type: "number" } },
    required: ["apiKey", "domain"],
  });
  assert.equal(form.oauth, false);
  assert.deepEqual(
    form.fields.map((f) => [f.name, f.kind, f.required]),
    [
      ["apiKey", "secret", true],
      ["domain", "text", true],
      ["region", "choice", false],
      ["sandbox", "boolean", false],
      ["port", "number", false],
    ],
  );
  assert.equal(form.fields[1].hint, "Your Acme subdomain");
  const oauth = credentialFields({ type: "object", properties: { clientId: { type: "string" }, clientSecret: { type: "string" }, oauthTokenData: { type: "object" }, authUrl: { type: "string" } }, required: [] });
  assert.equal(oauth.oauth, true);
  assert.deepEqual(oauth.fields.map((f) => f.name), ["clientId", "clientSecret"]);
});
