import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCatalog,
  checkWorkflow,
  findNodes,
  leafNodes,
  n8nBaseUrl,
  nodeDetails,
  prepareWorkflow,
  summarizeExecution,
  testCopy,
  triggerNodes,
  triggerRunData,
  writableWorkflow,
  type N8nWorkflow,
} from "../../src/lib/integrations/n8n-workflow";

// A small slice of an n8n instance's /types/nodes.json, in its real shape
const NODES_JSON = [
  {
    name: "n8n-nodes-base.webhook",
    displayName: "Webhook",
    group: ["trigger"],
    version: [1, 1.1, 2],
    description: "Starts the workflow when a webhook is called",
    defaults: { name: "Webhook" },
    properties: [
      { displayName: "HTTP Method", name: "httpMethod", type: "options", default: "GET", options: [{ name: "GET", value: "GET" }, { name: "POST", value: "POST" }] },
      { displayName: "Path", name: "path", type: "string", default: "", required: true },
    ],
  },
  { name: "n8n-nodes-base.scheduleTrigger", displayName: "Schedule Trigger", group: ["trigger", "schedule"], version: [1, 1.1, 1.2], description: "Runs on a schedule", properties: [] },
  { name: "n8n-nodes-base.manualTrigger", displayName: "Manual Trigger", group: ["trigger"], version: 1, description: "Runs when you click", properties: [] },
  {
    name: "n8n-nodes-base.slack",
    displayName: "Slack",
    group: ["output"],
    version: [2, 2.1, 2.2],
    description: "Consume Slack API",
    credentials: [
      { name: "slackApi", required: true, displayOptions: { show: { authentication: ["accessToken"] } } },
      { name: "slackOAuth2Api", required: true, displayOptions: { show: { authentication: ["oAuth2"] } } },
    ],
    properties: [
      { displayName: "Resource", name: "resource", type: "options", default: "message", options: [{ name: "Message", value: "message" }, { name: "Channel", value: "channel" }] },
      { displayName: "Text", name: "text", type: "string", default: "", required: true, displayOptions: { show: { resource: ["message"] } }, description: "The message text" },
    ],
  },
  // The same node listed again for an older version (n8n does this for split versions)
  { name: "n8n-nodes-base.slack", displayName: "Slack", group: ["output"], version: 1, description: "Consume Slack API", properties: [] },
  { name: "n8n-nodes-base.set", displayName: "Edit Fields (Set)", group: ["input"], version: [3, 3.3, 3.4], description: "Change or add fields", properties: [] },
  { name: "n8n-nodes-base.gmail", displayName: "Gmail", group: ["transform"], version: [2, 2.1], description: "Send and receive emails using Gmail", credentials: [{ name: "gmailOAuth2", required: true }], properties: [] },
];

const catalog = buildCatalog(NODES_JSON);

const node = (name: string, type: string, typeVersion: number, extra: Record<string, unknown> = {}) => ({ name, type, typeVersion, parameters: {}, ...extra });
const flow = (): N8nWorkflow => ({
  name: "New leads to Slack",
  nodes: [
    node("Webhook", "n8n-nodes-base.webhook", 2, { parameters: { httpMethod: "POST", path: "new-lead" } }),
    node("Tidy", "n8n-nodes-base.set", 3.4),
    node("Tell sales", "n8n-nodes-base.slack", 2.2, { parameters: { text: "New lead" }, credentials: { slackApi: { id: "c1", name: "Slack bot" } } }),
  ],
  connections: {
    Webhook: { main: [[{ node: "Tidy", type: "main", index: 0 }]] },
    Tidy: { main: [[{ node: "Tell sales", type: "main", index: 0 }]] },
  },
});

test("the n8n address: any page of the editor or the API becomes the instance's base address", () => {
  assert.equal(n8nBaseUrl("acme.app.n8n.cloud"), "https://acme.app.n8n.cloud");
  assert.equal(n8nBaseUrl("https://acme.app.n8n.cloud/home/workflows"), "https://acme.app.n8n.cloud");
  assert.equal(n8nBaseUrl("https://acme.app.n8n.cloud/workflow/abc123?x=1#y"), "https://acme.app.n8n.cloud");
  assert.equal(n8nBaseUrl("https://tools.example.com/n8n/api/v1/"), "https://tools.example.com/n8n");
  assert.equal(n8nBaseUrl("https://tools.example.com/n8n/"), "https://tools.example.com/n8n");
  assert.throws(() => n8nBaseUrl("http://acme.example.com"), /https/);
  assert.throws(() => n8nBaseUrl("ftp://x"), /https/);
  assert.throws(() => n8nBaseUrl(""), /address/);
  assert.throws(() => n8nBaseUrl("https://user:pass@acme.example.com"), /password/);
});

test("the catalog merges versions of the same node and knows triggers and credentials", () => {
  const slack = catalog.get("n8n-nodes-base.slack");
  assert.deepEqual(slack?.versions, [1, 2, 2.1, 2.2]);
  assert.deepEqual(slack?.credentials.map((c) => c.name), ["slackApi", "slackOAuth2Api"]);
  assert.equal(catalog.get("n8n-nodes-base.webhook")?.trigger, true);
  assert.equal(catalog.get("n8n-nodes-base.slack")?.trigger, false);
  assert.equal(buildCatalog("not a list").size, 0);
  assert.equal(buildCatalog([{ displayName: "no name" }, null]).size, 0);
});

test("finding nodes by what they do", () => {
  const found = findNodes(catalog, "slack");
  assert.equal(found[0].type, "n8n-nodes-base.slack");
  assert.equal(findNodes(catalog, "email")[0].type, "n8n-nodes-base.gmail");
  assert.ok(findNodes(catalog, "schedule").some((n) => n.type === "n8n-nodes-base.scheduleTrigger"));
  assert.deepEqual(findNodes(catalog, "zzzz-nothing"), []);
});

test("a node's details list its settings with options and when they show, for the newest version by default", () => {
  const details = nodeDetails(NODES_JSON, "n8n-nodes-base.slack");
  assert.ok(details);
  assert.match(details, /Slack \(n8n-nodes-base\.slack\), versions 1, 2, 2\.1, 2\.2/);
  assert.match(details, /typeVersion 2\.2/);
  assert.match(details, /resource \(options, default "message"\): message \| channel/);
  assert.match(details, /text \(string, required\).*shown when resource = message/);
  assert.match(details, /Credentials: slackApi \(when authentication = accessToken\), slackOAuth2Api \(when authentication = oAuth2\)/);
  assert.match(nodeDetails(NODES_JSON, "n8n-nodes-base.slack", 1) ?? "", /typeVersion 1\b/);
  assert.equal(nodeDetails(NODES_JSON, "n8n-nodes-base.nope"), null);
});

test("a correct workflow passes the check", () => {
  const result = checkWorkflow(flow(), catalog);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.warnings, []);
});

test("the check finds what would stop the workflow from working", () => {
  const wf = flow();
  wf.nodes.push(node("Tidy", "n8n-nodes-base.set", 3.4));
  wf.nodes.push(node("Mystery", "n8n-nodes-base.doesNotExist", 1));
  wf.nodes.push(node("Old Slack", "n8n-nodes-base.slack", 9));
  wf.connections.Tidy.main[0]!.push({ node: "Nowhere", type: "main", index: 0 });
  wf.connections.Ghost = { main: [[{ node: "Tidy", type: "main", index: 0 }]] };
  const { problems } = checkWorkflow(wf, catalog);
  const text = problems.join("\n");
  assert.match(text, /Two steps are called "Tidy"/);
  assert.match(text, /"Mystery".*n8n-nodes-base\.doesNotExist.*isn't installed/);
  assert.match(text, /"Old Slack".*version 9.*1, 2, 2\.1, 2\.2/);
  assert.match(text, /"Tidy" connects to "Nowhere"/);
  assert.match(text, /"Ghost" isn't a step/);
  assert.match(text, /"Old Slack" needs a credential/);
});

test("the check needs a name, steps and a trigger, and a credential with an id", () => {
  assert.match(checkWorkflow({ name: "", nodes: [], connections: {} }, catalog).problems.join("\n"), /name[^]*no steps/);
  const noTrigger = flow();
  noTrigger.nodes = noTrigger.nodes.slice(1);
  delete noTrigger.connections.Webhook;
  assert.match(checkWorkflow(noTrigger, catalog).problems.join("\n"), /no trigger/);
  const badCred = flow();
  badCred.nodes[2]!.credentials = { slackApi: { name: "Slack bot" } };
  assert.match(checkWorkflow(badCred, catalog).problems.join("\n"), /"Tell sales".*credential.*id/);
  const wrongCred = flow();
  wrongCred.nodes[2].credentials = { gmailOAuth2: { id: "c9", name: "Mail" } };
  assert.match(checkWorkflow(wrongCred, catalog).problems.join("\n"), /"Tell sales" uses a gmailOAuth2 credential.*slackApi, slackOAuth2Api/);
  const badVersion = flow();
  badVersion.nodes[1].typeVersion = "3" as unknown as number;
  assert.match(checkWorkflow(badVersion, catalog).problems.join("\n"), /"Tidy".*typeVersion/);
});

test("steps nothing leads to are a warning, and disabled steps are left out", () => {
  const wf = flow();
  wf.nodes.push(node("Loose end", "n8n-nodes-base.set", 3.4));
  wf.nodes.push(node("Switched off", "n8n-nodes-base.set", 3.4, { disabled: true }));
  const { problems, warnings } = checkWorkflow(wf, catalog);
  assert.deepEqual(problems, []);
  assert.match(warnings.join("\n"), /"Loose end" isn't connected/);
  assert.doesNotMatch(warnings.join("\n"), /Switched off/);
});

test("without the catalog only the shape is checked (types and versions can't be)", () => {
  const wf = flow();
  wf.nodes[1].type = "n8n-nodes-base.doesNotExist";
  const result = checkWorkflow(wf, null);
  assert.deepEqual(result.problems, []);
  assert.match(result.warnings.join("\n"), /node list/);
  // A trigger is still recognised by its name
  assert.deepEqual(triggerNodes(flow(), null).map((n) => n.name), ["Webhook"]);
});

test("prepare fills in ids, positions left to right, webhook ids and the run order", () => {
  const wf = prepareWorkflow(flow());
  assert.ok(wf.nodes.every((n) => typeof n.id === "string" && n.id.length > 8));
  const x = (name: string) => wf.nodes.find((n) => n.name === name)?.position?.[0] ?? -1;
  assert.ok(x("Webhook") < x("Tidy") && x("Tidy") < x("Tell sales"));
  assert.equal(typeof wf.nodes[0].webhookId, "string");
  assert.equal(wf.settings?.executionOrder, "v1");
  // Positions and ids already there are kept
  const kept = flow();
  kept.nodes[0].position = [5, 6];
  kept.nodes[0].id = "keep-me";
  const again = prepareWorkflow(kept);
  assert.deepEqual(again.nodes[0].position, [5, 6]);
  assert.equal(again.nodes[0].id, "keep-me");
});

test("only the fields n8n accepts are sent when saving", () => {
  const saved = { ...flow(), id: "w1", active: true, createdAt: "x", updatedAt: "y", versionId: "v", tags: [], shared: [], settings: { executionOrder: "v1", timezone: "Europe/London", binaryMode: "separate", whoKnows: 1 } } as unknown as N8nWorkflow;
  const body = writableWorkflow(saved);
  assert.deepEqual(Object.keys(body).sort(), ["connections", "name", "nodes", "settings"]);
  assert.deepEqual(body.settings, { executionOrder: "v1", timezone: "Europe/London" });
});

test("the last steps of each branch and the test run's starting data", () => {
  const wf = flow();
  wf.nodes.push(node("Also log", "n8n-nodes-base.set", 3.4));
  wf.connections.Tidy.main[0]!.push({ node: "Also log", type: "main", index: 0 });
  assert.deepEqual(leafNodes(wf).sort(), ["Also log", "Tell sales"]);
  const run = triggerRunData("Webhook", [{ email: "a@b.test" }, { email: "c@d.test" }], "n8n-nodes-base.webhook");
  const out = run.Webhook[0].data.main[0];
  assert.equal(out.length, 2);
  // A webhook's data arrives under body, like a real call
  assert.deepEqual(out[0].json.body, { email: "a@b.test" });
  const plain = triggerRunData("Start", { name: "x" }, "n8n-nodes-base.manualTrigger");
  assert.deepEqual(plain.Start[0].data.main[0][0].json, { name: "x" });
});

test("the test copy swaps the trigger for a test webhook with the same name, so the steps stay connected", () => {
  const copy = testCopy(flow(), "baba-test-123", catalog);
  assert.match(copy.name, /^\[Baba test\]/);
  const trigger = copy.nodes.find((n) => n.name === "Webhook");
  assert.equal(trigger?.type, "n8n-nodes-base.webhook");
  assert.equal(trigger?.parameters.path, "baba-test-123");
  assert.equal(trigger?.parameters.httpMethod, "POST");
  assert.deepEqual(copy.connections, flow().connections);
  const scheduled = flow();
  scheduled.nodes[0] = node("Every Monday", "n8n-nodes-base.scheduleTrigger", 1.2);
  scheduled.connections = { "Every Monday": scheduled.connections.Webhook, Tidy: scheduled.connections.Tidy };
  const copy2 = testCopy(scheduled, "p", catalog);
  assert.equal(copy2.nodes.find((n) => n.name === "Every Monday")?.type, "n8n-nodes-base.webhook");
});

test("an execution is summed up step by step, with errors and a sample of what each step made", () => {
  const execution = {
    id: "77",
    status: "error",
    data: {
      resultData: {
        error: { message: "Slack said: channel_not_found" },
        lastNodeExecuted: "Tell sales",
        runData: {
          Webhook: [{ executionStatus: "success", data: { main: [[{ json: { body: { email: "a@b.test" } } }]] } }],
          Tidy: [{ executionStatus: "success", data: { main: [[{ json: { email: "a@b.test", source: "site" } }, { json: { email: "c@d.test" } }]] } }],
          "Tell sales": [{ executionStatus: "error", error: { message: "channel_not_found", description: "The channel #saless doesn't exist" } }],
        },
      },
    },
  };
  const summary = summarizeExecution(execution, flow());
  assert.equal(summary.ok, false);
  assert.match(summary.text, /Test run 77: failed/);
  assert.match(summary.text, /✓ Webhook: 1 item/);
  assert.match(summary.text, /✓ Tidy: 2 items.*"source":"site"/);
  assert.match(summary.text, /✗ Tell sales: channel_not_found.*#saless/);
  const ok = summarizeExecution({ id: "78", status: "success", data: { resultData: { runData: { Webhook: [{ data: { main: [[{ json: {} }]] } }], Tidy: [{ data: { main: [[{ json: {} }]] } }], "Tell sales": [{ data: { main: [[{ json: { ok: true } }]] } }] } } } }, flow());
  assert.equal(ok.ok, true);
  assert.match(ok.text, /Test run 78: worked/);
  // A step that should have run but didn't is called out
  const partial = summarizeExecution({ id: "79", status: "success", data: { resultData: { runData: { Webhook: [{ data: { main: [[{ json: {} }]] } }], Tidy: [{ data: { main: [[]] } }] } } } }, flow());
  assert.match(partial.text, /Tidy: 0 items/);
  assert.match(partial.text, /Didn't run: Tell sales/);
  assert.equal(partial.ok, false);
  // A step that errored while the run as a whole says "success" (continue on fail) still fails the test
  const soft = summarizeExecution({ id: "83", status: "success", data: { resultData: { runData: { Webhook: [{ data: { main: [[{ json: {} }]] } }], Tidy: [{ data: { main: [[{ json: {} }]] } }], "Tell sales": [{ executionStatus: "error", error: { message: "Slack said no" } }] } } } }, flow());
  assert.equal(soft.ok, false);
  assert.match(soft.text, /✗ Tell sales: Slack said no/);
  // Long output is cut
  const big = summarizeExecution({ id: "80", status: "success", data: { resultData: { runData: { Webhook: [{ data: { main: [[{ json: { text: "x".repeat(5000) } }]] } }] } } } }, { ...flow(), nodes: [flow().nodes[0]], connections: {} });
  assert.ok(big.text.length < 1500);
  // Still running, or no data kept
  assert.match(summarizeExecution({ id: "81", status: "running" }, flow()).text, /still running/);
  assert.match(summarizeExecution({ id: "82", status: "success" }, flow()).text, /didn't keep the details/);
});
