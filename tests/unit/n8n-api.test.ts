import assert from "node:assert/strict";
import { test } from "node:test";
import { createN8nApi, N8nError } from "../../src/lib/integrations/n8n-api";

type Call = { method: string; path: string; query: Record<string, string>; body?: unknown; key: string | null };

/** A fake n8n (public API v1, X-N8N-API-KEY). `old`: an n8n from before /publish and /run existed. */
function fakeN8n(opts: { old?: boolean; status?: Record<string, number> } = {}) {
  const calls: Call[] = [];
  const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/n8n/, "");
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const key = new Headers(init.headers).get("x-n8n-api-key");
    calls.push({ method: init.method ?? "GET", path, query: Object.fromEntries(url.searchParams), body, key });
    if (path === "/types/nodes.json") return json(200, [{ name: "n8n-nodes-base.set", version: 3 }]);
    if (key !== "good-key") return json(401, { message: "unauthorized" });
    const forced = opts.status?.[`${init.method ?? "GET"} ${path}`];
    if (forced) return json(forced, { message: forced === 403 ? "Forbidden" : "Conflict: Workflow has a webhook path conflict" });
    if (opts.old && /\/(publish|unpublish|run)$/.test(path)) return json(404, { message: "not found" });
    if (path === "/api/v1/workflows" && init.method === "POST") return json(200, { id: "w1", ...body, active: false });
    if (path === "/api/v1/workflows") return json(200, { data: [{ id: "w1", name: "Leads", active: true }], nextCursor: "abc" });
    if (/^\/api\/v1\/workflows\/w1\/(publish|activate|unpublish|deactivate)$/.test(path)) return json(200, { id: "w1", active: !/un|de/.test(path) });
    if (path === "/api/v1/workflows/w1/run") return json(200, { executionId: "55" });
    if (path === "/api/v1/workflows/w1") return json(200, { id: "w1", name: "Leads", nodes: [], connections: {} });
    if (path === "/api/v1/executions/55") return json(200, { id: "55", status: "success" });
    if (path === "/api/v1/executions") return json(200, { data: [{ id: "55", status: "success" }], nextCursor: null });
    if (path === "/api/v1/credentials" && init.method === "POST") return json(200, { id: "c1", name: body.name, type: body.type });
    if (path === "/api/v1/credentials") return json(200, { data: [{ id: "c1", name: "Slack bot", type: "slackApi" }], nextCursor: null });
    if (path === "/api/v1/credentials/schema/slackApi") return json(200, { type: "object", properties: { accessToken: { type: "string" } }, required: ["accessToken"], additionalProperties: false });
    if (path === "/api/v1/credentials/c1/test") return json(200, { status: "OK", message: "Connection successful!" });
    if (path === "/api/v1/credentials/c1") return json(200, {});
    return json(404, { message: "not found" });
  };
  return { calls, fetchImpl: fetchImpl as typeof fetch };
}

const api = (f: ReturnType<typeof fakeN8n>, key = "good-key") => createN8nApi("https://acme.example.com/n8n", key, { fetch: f.fetchImpl });

test("every API call sends the key in n8n's header, under /api/v1 of the instance's address", async () => {
  const f = fakeN8n();
  const list = await api(f).listWorkflows({ limit: 50, cursor: "x", name: "Leads" });
  assert.equal(list.data[0].id, "w1");
  assert.equal(list.nextCursor, "abc");
  assert.deepEqual(f.calls[0], { method: "GET", path: "/api/v1/workflows", query: { limit: "50", cursor: "x", name: "Leads" }, body: undefined, key: "good-key" });
});

test("a wrong key, a missing permission and a conflict give plain explanations", async () => {
  await assert.rejects(api(fakeN8n(), "bad").listWorkflows(), (e: unknown) => e instanceof N8nError && e.status === 401 && /didn't accept the API key/.test(e.message));
  await assert.rejects(api(fakeN8n({ status: { "GET /api/v1/credentials": 403 } })).listCredentials(), (e: unknown) => e instanceof N8nError && e.status === 403 && /permission/.test(e.message));
  await assert.rejects(api(fakeN8n({ status: { "POST /api/v1/workflows/w1/publish": 409 } })).publish("w1"), /webhook path conflict/);
});

test("creating and replacing send only what n8n accepts", async () => {
  const f = fakeN8n();
  const wf = { name: "Leads", nodes: [], connections: {}, settings: { executionOrder: "v1", binaryMode: "x" }, id: "zzz", active: true };
  await api(f).createWorkflow(wf);
  await api(f).updateWorkflow("w1", wf);
  assert.deepEqual(f.calls[0].body, { name: "Leads", nodes: [], connections: {}, settings: { executionOrder: "v1" } });
  assert.equal(f.calls[1].method, "PUT");
  assert.equal(f.calls[1].path, "/api/v1/workflows/w1");
});

test("publishing uses /publish, and /activate on older n8n (same for unpublishing)", async () => {
  const f = fakeN8n();
  await api(f).publish("w1");
  await api(f).unpublish("w1");
  assert.deepEqual(f.calls.map((c) => c.path), ["/api/v1/workflows/w1/publish", "/api/v1/workflows/w1/unpublish"]);
  const old = fakeN8n({ old: true });
  await api(old).publish("w1");
  await api(old).unpublish("w1");
  assert.deepEqual(old.calls.map((c) => c.path), ["/api/v1/workflows/w1/publish", "/api/v1/workflows/w1/activate", "/api/v1/workflows/w1/unpublish", "/api/v1/workflows/w1/deactivate"]);
});

test("running with test data, and reading executions with their data", async () => {
  const f = fakeN8n();
  const run = await api(f).runWorkflow("w1", { runData: { Start: [] }, destinationNode: { nodeName: "End", mode: "inclusive" } });
  assert.equal(run.executionId, "55");
  assert.equal(f.calls[0].method, "POST");
  assert.deepEqual(f.calls[0].body, { runData: { Start: [] }, destinationNode: { nodeName: "End", mode: "inclusive" } });
  await api(f).getExecution("55");
  assert.deepEqual(f.calls[1].query, { includeData: "true" });
  await api(f).listExecutions({ workflowId: "w1", limit: 5 });
  assert.deepEqual(f.calls[2].query, { workflowId: "w1", limit: "5" });
  // An older n8n has no run API: that's a 404 the caller can tell apart
  await assert.rejects(api(fakeN8n({ old: true })).runWorkflow("w1", { runData: {}, destinationNode: { nodeName: "x", mode: "inclusive" } }), (e: unknown) => e instanceof N8nError && e.status === 404);
});

test("credentials: list, field list, create, test and delete", async () => {
  const f = fakeN8n();
  const a = api(f);
  assert.equal((await a.listCredentials()).data[0].type, "slackApi");
  assert.deepEqual((await a.credentialSchema("slackApi")).required, ["accessToken"]);
  const made = await a.createCredential({ name: "Slack bot", type: "slackApi", data: { accessToken: "xoxb-1" } });
  assert.equal(made.id, "c1");
  assert.deepEqual(f.calls[2].body, { name: "Slack bot", type: "slackApi", data: { accessToken: "xoxb-1" } });
  assert.deepEqual(await a.testCredential("c1"), { status: "OK", message: "Connection successful!" });
  await a.deleteCredential("c1");
  assert.equal(f.calls.at(-1)?.method, "DELETE");
});

test("the node list comes from the instance's editor files, without the API key", async () => {
  const f = fakeN8n();
  const nodes = await api(f).nodeTypes();
  assert.ok(Array.isArray(nodes));
  assert.equal(f.calls[0].path, "/types/nodes.json");
  assert.equal(f.calls[0].key, null);
});

test("the instance's error text is kept short and never repeats the key", async () => {
  const f = {
    fetchImpl: (async () => new Response(JSON.stringify({ message: `bad request good-key ${"x".repeat(2000)}` }), { status: 400 })) as typeof fetch,
    calls: [],
  };
  await assert.rejects(api(f as unknown as ReturnType<typeof fakeN8n>).listWorkflows(), (e: unknown) => e instanceof Error && !e.message.includes("good-key") && e.message.length < 700);
});

test("redirects aren't followed, empty filters aren't sent, and a 405 also falls back to the older path", async () => {
  let seen: RequestInit | undefined;
  const moved = { fetchImpl: (async (_u: unknown, init: RequestInit) => ((seen = init), new Response("", { status: 302, headers: { location: "https://elsewhere.example.com" } }))) as typeof fetch, calls: [] };
  await assert.rejects(api(moved as unknown as ReturnType<typeof fakeN8n>).listWorkflows(), (e: unknown) => e instanceof N8nError && e.status === 302 && /another address/.test(e.message));
  assert.equal(seen?.redirect, "manual");
  const f = fakeN8n();
  await api(f).listWorkflows({ name: "", cursor: undefined, limit: 5 });
  assert.deepEqual(f.calls[0].query, { limit: "5" });
  const g = fakeN8n({ status: { "POST /api/v1/workflows/w1/publish": 405 } });
  await api(g).publish("w1");
  assert.deepEqual(g.calls.map((c) => c.path), ["/api/v1/workflows/w1/publish", "/api/v1/workflows/w1/activate"]);
});

test("an n8n that can't be reached, or that answers with a web page, gives a plain explanation", async () => {
  const down = { fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch, calls: [] };
  await assert.rejects(api(down as unknown as ReturnType<typeof fakeN8n>).listWorkflows(), (e: unknown) => e instanceof N8nError && e.status === 0 && /Couldn't reach n8n/.test(e.message));
  const page = { fetchImpl: (async () => new Response("<html>login</html>", { status: 200 })) as typeof fetch, calls: [] };
  await assert.rejects(api(page as unknown as ReturnType<typeof fakeN8n>).listWorkflows(), /isn't JSON/);
});
