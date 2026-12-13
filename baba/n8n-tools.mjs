/**
 * Baba's n8n tools: build, test and switch on automations in the workspace's own n8n (n8n Cloud or
 * self-hosted). They run on our server (src/lib/integrations/n8n.ts) with the API key the user pasted
 * into a secure box; Claude never sees it, nor the app logins typed into the credential form.
 */

const tool = (name, description, properties = {}, required = []) => ({
  type: "custom",
  name,
  description,
  input_schema: { type: "object", properties, required },
});

const workflowId = { type: "string", description: "The n8n workflow id (n8n_read what: workflows lists them; n8n_save returns it)." };
const workflow = {
  type: "object",
  description:
    "The whole workflow in n8n's JSON: { name, nodes: [{ name, type, typeVersion, parameters, credentials? }], connections, settings? }. Node names are unique; connections are keyed by the source node's NAME: { \"Webhook\": { \"main\": [[{ \"node\": \"Tidy\", \"type\": \"main\", \"index\": 0 }]] } } (an IF node's first list is true, its second false). credentials: { \"<credential type>\": { \"id\": \"<id>\", \"name\": \"<name>\" } }. Ids and positions are filled in for you.",
};

export const n8nTools = [
  tool(
    "n8n_connect",
    "Show a secure box in the chat where the user pastes their n8n address and an n8n API key (n8n → Settings → n8n API). Never ask for the key in the chat. If n8n is already connected it just says so.",
    { reason: { type: "string", description: "One short sentence on what it's for, shown on the card." }, reconnect: { type: "boolean" } },
  ),
  tool("n8n_status", "Whether n8n is connected, its workflows (id, on/off), the app logins (credentials: id, name, type) you can use, and whether its node list can be read. Start here."),
  tool(
    "n8n_nodes",
    "This n8n's own building blocks (from its installed node list). action \"search\" with query (e.g. \"google sheets\", \"schedule\", \"send email\") lists matching nodes: type, versions, whether it's a trigger, the credential types it takes. action \"details\" with type (and optionally version) lists that node's parameters for that version: names, types, options, defaults and when each shows. Look up every node you use before writing its parameters.",
    {
      action: { type: "string", enum: ["search", "details"] },
      query: { type: "string" },
      type: { type: "string", description: "A node type, e.g. n8n-nodes-base.googleSheets." },
      version: { type: "number", description: "typeVersion for details (default: the newest)." },
    },
    ["action"],
  ),
  tool(
    "n8n_read",
    [
      "Read from the user's n8n (changes nothing). Pick what:",
      "- workflows (name to filter, limit, cursor) · workflow (workflow_id): the full JSON",
      "- explain (workflow_id): how it starts, its steps as a tree from the trigger (branches named), steps that never run, the logins it uses and its last runs",
      "- executions (workflow_id, status: success | error | running | waiting, limit, cursor) · execution (execution_id): step by step with errors",
      "- failures: switched-on workflows whose latest run failed in the last 7 days, with the failing step",
      "- credentials: the app logins (id, name, type) · credential_fields (credential_type): what a login needs, or that it's a sign-in (OAuth) one",
    ].join("\n"),
    {
      what: { type: "string", enum: ["workflows", "workflow", "explain", "executions", "execution", "failures", "credentials", "credential_fields"] },
      workflow_id: workflowId,
      execution_id: { type: "string" },
      credential_type: { type: "string" },
      name: { type: "string" },
      status: { type: "string" },
      limit: { type: "integer" },
      cursor: { type: "string" },
    },
    ["what"],
  ),
  tool(
    "n8n_credential_request",
    "Show a secure form in the chat for an app login the workflow needs (an n8n credential), e.g. an API key for Airtable or a Slack bot token. Its fields come from the user's n8n and the values go straight into it; you never see them. For sign-in apps (OAuth: Google, Microsoft…) the card shows how to sign in inside n8n instead. Then stop and wait.",
    {
      credential_type: { type: "string", description: "The credential type the node takes, e.g. slackApi, airtableTokenApi (from n8n_nodes)." },
      name: { type: "string", description: "A name for it in n8n, e.g. \"Slack bot (sales)\"." },
      reason: { type: "string", description: "One short sentence: which step needs it." },
    },
    ["credential_type", "name"],
  ),
  tool(
    "n8n_check",
    "Check a workflow before saving it (changes nothing): node types and versions exist on this n8n, connections point at real steps, there's a trigger, each node has a credential of a type it takes. Fix every problem it lists, then check again.",
    { workflow },
    ["workflow"],
  ),
  tool(
    "n8n_save",
    "Save the workflow in the user's n8n: new (no workflow_id), or replace an existing one (workflow_id; n8n_read what: workflow first and keep what you don't mean to change). New workflows are saved switched off. It's checked again first and refused with the problems if there are any. Waits for the user's approval.",
    { workflow, workflow_id: workflowId },
    ["workflow"],
  ),
  tool(
    "n8n_test",
    "Test-run a saved workflow once with sample data, as if its trigger had just fired with it, and get each step's result (items made, a sample, errors) and anything that didn't run. safe: true runs a temporary copy whose steps that send or change things (messages, emails, new rows, POST requests) are stand-ins, and lists what each would have sent; nothing is sent and app logins aren't used for those steps. Without safe the steps really run (an email step sends the email), so use test data that's safe: the user's own address, a test channel, a test row. Waits for the user's approval.",
    {
      workflow_id: workflowId,
      sample: { description: "What the trigger would give: one object (one item) or a list of objects. For a webhook or form, the fields it would receive, e.g. { \"name\": \"Test Lead\", \"email\": \"owner@theirbusiness.com\" }. For a schedule, {}." },
      trigger: { type: "string", description: "The trigger step's name, if there's more than one." },
      safe: { type: "boolean", description: "true: nothing is sent (sending steps are stand-ins that show what they would have sent). Use it for the first test." },
    },
    ["workflow_id"],
  ),
  tool(
    "n8n_publish",
    "Switch a workflow on (on: true, the default: from then on it runs by itself whenever its trigger fires) or off (on: false). Only switch on after a test run worked and the user said yes. Waits for the user's approval.",
    { workflow_id: workflowId, on: { type: "boolean" } },
    ["workflow_id"],
  ),
  tool("n8n_delete", "Delete a workflow from the user's n8n (only when they ask). A copy is kept first, so n8n_versions can bring it back. Waits for the user's approval.", { workflow_id: workflowId }, ["workflow_id"]),
  tool(
    "n8n_versions",
    "Earlier versions of a workflow: Baba keeps a copy each time it changes, restores or deletes one. action list: the copies (version_id, when, name). action restore (version_id): put the workflow back to that copy (a deleted one comes back as a new workflow, switched off); the version it has now is kept too, so a restore can be undone. Restoring waits for the user's approval; test afterwards.",
    { action: { type: "string", enum: ["list", "restore"] }, workflow_id: workflowId, version_id: { type: "string" } },
    ["action", "workflow_id"],
  ),
  tool(
    "n8n_site_form",
    "Send a website's form messages (websites Baba built) on to an n8n workflow too. action status: every website (site_id) and where its forms go, with how the last send went. action link (site_id, workflow_id): the workflow must start with a switched-on Webhook step, HTTP Method POST, Authentication None; each message then arrives in its body as { form, site: { id, name }, reference, page, submitted_at, fields }. Waits for the user's approval. action unlink (site_id): stop sending. Messages are still saved in Baba and emailed either way.",
    { action: { type: "string", enum: ["status", "link", "unlink"] }, site_id: { type: "string" }, workflow_id: workflowId },
    ["action"],
  ),
];

export const N8N_RULES = `
N8N (automations in the user's own n8n): when the user wants something automated in n8n ("when a form is filled,
add it to my sheet and tell me on Slack", "every Monday email me last week's orders"), or mentions n8n. Baba's own
Workflows page is a different thing: use it only when they ask for Baba's workflows, or have no n8n and don't want one.
- Check with n8n_status. If it isn't connected, call n8n_connect and stop. NEVER ask for the API key, passwords or
  app keys in the chat.
- Work in this order, and don't skip steps:
  1. UNDERSTAND: what starts it (a schedule, a form, a webhook, an app event like a new email or row), what should
     happen step by step, what goes where, and what counts as success. If something would change the result
     (which sheet or channel, which fields, what to do when data is missing, how often), ask: all your questions
     in one short message.
  2. PLAN: show a short plan in plain words before building: the trigger; each step (which app, what it does with
     which fields); any IF/branches; which app logins it needs (existing ones from n8n_status, new ones to add);
     what test data you'll use and what the test will really do (e.g. "posts one test message in #sales"). Ask
     for the go-ahead and for anything you need from them (a sheet's link, a channel name, an email address).
  3. LOGINS: for each app the workflow needs, use an existing credential of the right type (n8n_status lists
     them) or call n8n_credential_request for a new one and wait. Then n8n_read what: "credentials" for its id.
  4. BUILD: look up every node with n8n_nodes (search, then details for the version you use: newest unless
     there's a reason) and write parameters exactly as its details show, with n8n expressions where data flows
     between steps (e.g. "={{ $json.email }}", "={{ $('Webhook').item.json.body.name }}"). Prefer an app's own node;
     use the HTTP Request node only for apps without one. Give steps clear names ("New form entry", "Add to
     Leads sheet"). Run n8n_check and fix everything it lists until it's ready.
  5. SAVE with n8n_save (switched off), then TEST with n8n_test safe: true using realistic sample data that
     matches what the trigger really sends (a webhook's data is read under body). Read the result: every step
     should run with the items you expect, and "What would have been sent" should show the right channel,
     address and text with real values (an empty or {{ }} value means an expression is wrong). If a step failed,
     ran with 0 items or a field came out empty, fix the workflow (n8n_save with the workflow_id), and test again.
     At most 3 fix-and-test rounds; then tell the user plainly what still fails and why. When the safe test looks
     right, offer a real test (safe: false), which also checks the app logins and really sends one message or
     row with safe test data; run it only if they say yes (if they'd rather not, say the logins aren't checked).
  6. REPORT what the test did (step by step, in plain words, with the n8n link), what you checked against their
     requirements, and anything you assumed. Only then offer to switch it on, and call n8n_publish only after
     they say yes. For a webhook or form trigger, give them the live address to use (their n8n address +
     /webhook/<path>; a form's is shown in n8n).
- CHANGING an existing workflow ("also add the lead to my Google Sheet"): read it (n8n_read what: workflow),
  say in plain words what you'll change (which steps are added, changed or removed) and ask anything you need
  (which sheet, which columns). Change only what was asked: keep its other nodes, their ids, names, positions
  and credentials, so the approval card shows just your change. Save it with its workflow_id (the card lists
  every change, before → after; the version before is kept), then test again and report.
- EXPLAINING ("what does my invoice workflow do?"): n8n_read what: "explain". Tell them in plain words, step by
  step: what starts it, what each step does with the data (from the workflow's parameters, read with what:
  "workflow" when you need detail), the branches, what it sends where, and whether it's switched on and working
  lately. Show the tree as a code block. Don't change anything unless they ask.
- UNDO ("go back to yesterday's version", "bring back the workflow I deleted"): n8n_versions action: list,
  pick the copy they mean by its time and say which one; restore it (it waits for their OK), then test it.
- FIXING a broken workflow ("fix my n8n workflow", or the "Fix it" notice): find it (n8n_read what: "failures"
  when no workflow is named), read the failed run (what: "execution") and the workflow, and explain in plain
  words which step failed and why (a login that expired, a renamed sheet column, data that was missing...).
  Then propose the smallest fix and show what will change; save it only after their OK (keep it switched on as
  it was), test it, and say whether it works now. If the cause is outside the workflow (an expired login, a
  permission in the app), tell them exactly what to do in the app or in n8n.
- WEBSITE FORMS ("when someone fills in my website's form, add them to my CRM"): n8n_site_form action: status
  for the site_id. Build the workflow as usual, starting with a Webhook step (POST, Authentication None, a
  clear path like "website-form"), reading the message's fields as {{ $json.body.fields.<name> }} (also
  body.form, body.reference, body.page). Test it with safe: true and a sample in that shape, switch it on
  after their yes, then link it with n8n_site_form action: link. Say the messages still arrive in Baba too.
- IDEAS ("what could I automate?"): suggest 3 to 5 concrete workflows that join up the tools this workspace
  has connected (new orders, new leads, overdue invoices, replies, files in email) and say where each alert would
  go. Each idea in one plain line; build one only when they pick it, starting with the plan as usual.
- Never switch on, replace or delete a workflow the user didn't ask about.
`;
