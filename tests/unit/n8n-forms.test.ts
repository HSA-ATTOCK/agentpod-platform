import assert from "node:assert/strict";
import { test } from "node:test";
import { formHookFrom, formPayload } from "../../src/lib/integrations/n8n-forms";
import type { N8nWorkflow } from "../../src/lib/integrations/n8n-workflow";

const hook = (parameters: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ name: "Website form", type: "n8n-nodes-base.webhook", typeVersion: 2, parameters, ...extra });
const wf = (nodes: N8nWorkflow["nodes"], active = true): N8nWorkflow => ({ name: "Leads", nodes, connections: {}, active });

test("the form address comes from the workflow's switched-on POST webhook", () => {
  assert.deepEqual(formHookFrom(wf([hook({ path: "leads", httpMethod: "POST" })])), { path: "leads", node: "Website form" });
  // A leading slash is dropped, like n8n does
  assert.deepEqual(formHookFrom(wf([hook({ path: "/site/leads", httpMethod: "POST" })])), { path: "site/leads", node: "Website form" });
  // The first POST webhook wins when there are several
  const two = wf([hook({ path: "a", httpMethod: "GET" }), { ...hook({ path: "b", httpMethod: "POST" }), name: "Second" }]);
  assert.deepEqual(formHookFrom(two), { path: "b", node: "Second" });
  // Authentication "none" is fine
  assert.ok("path" in formHookFrom(wf([hook({ path: "x", httpMethod: "POST", authentication: "none" })])));
});

test("what stops a workflow taking form messages is said plainly", () => {
  const problem = (w: N8nWorkflow) => {
    const r = formHookFrom(w);
    assert.ok("problem" in r, JSON.stringify(r));
    return r.problem;
  };
  assert.match(problem(wf([{ name: "Every day", type: "n8n-nodes-base.scheduleTrigger", typeVersion: 1, parameters: {} }])), /doesn't start with a Webhook step/);
  assert.match(problem(wf([hook({ path: "x", httpMethod: "POST" }, { disabled: true })])), /doesn't start with a Webhook step/);
  assert.match(problem(wf([hook({ path: "x" })])), /takes GET.*POST/);
  assert.match(problem(wf([hook({ path: "", httpMethod: "POST" })])), /no path/);
  assert.match(problem(wf([hook({ path: "lead/:id", httpMethod: "POST" })])), /fixed path/);
  assert.match(problem(wf([hook({ path: "x", httpMethod: "POST", authentication: "headerAuth" })])), /Authentication to None/);
  assert.match(problem(wf([hook({ path: "x", httpMethod: "POST" })], false)), /switched off/);
});

test("the message sent to n8n: the visitor's fields, the form, the site and the reference", () => {
  const at = new Date("2027-01-10T09:30:00Z");
  const payload = formPayload({ siteId: "s1", siteName: "Ann's Bakery", formName: "contact", reference: "K7Q2MX", page: "https://ann.test/contact", data: { name: "Ann", email: "ann@x.test", _ref: "K7Q2MX", _site_check: "1" }, at });
  assert.deepEqual(payload, {
    form: "contact",
    site: { id: "s1", name: "Ann's Bakery" },
    reference: "K7Q2MX",
    page: "https://ann.test/contact",
    submitted_at: "2027-01-10T09:30:00.000Z",
    fields: { name: "Ann", email: "ann@x.test" },
  });
  assert.equal(formPayload({ siteId: "s1", siteName: "A", formName: "f", reference: "R", page: null, data: {}, at }).page, null);
});
