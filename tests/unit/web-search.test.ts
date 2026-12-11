import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SEARCH_MODEL, searchWeb } from "../../src/lib/web-search/search-web.mjs";

// The built-in web_search returns nothing when the environment allows no web hosts (Baba's sandbox
// allows none, so nothing an agent reads can be sent out from it). search_web runs the search on
// Baba's server instead, through Claude's own web search on the cheapest model.

type Body = { model: string; system: string; tools: unknown[]; output_config?: { effort?: string }; messages: { role: string; content: unknown }[] };
const usage = (input: number, output: number, searches: number) => ({
  input_tokens: input,
  output_tokens: output,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  server_tool_use: { web_search_requests: searches, web_fetch_requests: 0 },
});

function fakeClient(responses: unknown[]) {
  const calls: Body[] = [];
  return {
    calls,
    messages: {
      create: async (body: Body) => {
        calls.push(structuredClone(body));
        const next = responses.shift();
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
}

const answered = {
  stop_reason: "end_turn",
  usage: usage(12_000, 300, 1),
  content: [
    { type: "server_tool_use", id: "srv1", name: "web_search", input: { query: "UK standard VAT rate" } },
    {
      type: "web_search_tool_result",
      tool_use_id: "srv1",
      content: [
        { type: "web_search_result", url: "https://www.gov.uk/guidance/rates-of-vat-on-different-goods-and-services", title: "VAT rates on different goods and services - GOV.UK", page_age: "2 January 2026", encrypted_content: "x" },
        { type: "web_search_result", url: "https://example.com/vat-guide", title: "A VAT guide", page_age: null, encrypted_content: "y" },
      ],
    },
    {
      type: "text",
      text: "The UK standard VAT rate is 20%.",
      citations: [
        {
          type: "web_search_result_location",
          url: "https://www.gov.uk/guidance/rates-of-vat-on-different-goods-and-services",
          title: "VAT rates on different goods and services - GOV.UK",
          cited_text: "Standard rate 20% Most goods and services",
          encrypted_index: "z",
        },
      ],
    },
    { type: "text", text: " Hot takeaway food is standard-rated.", citations: null },
  ],
};

test("search_web: searches on the cheapest model and returns the answer with the pages it quotes", async () => {
  const client = fakeClient([structuredClone(answered)]);
  const result = await searchWeb(client, "  UK standard VAT rate  ");
  assert.equal(client.calls.length, 1);
  const body = client.calls[0];
  assert.equal(body.model, SEARCH_MODEL);
  assert.equal(SEARCH_MODEL, "claude-haiku-5-5");
  assert.equal(body.output_config?.effort, "low");
  assert.deepEqual(body.tools, [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }]);
  assert.match(JSON.stringify(body.messages[0].content), /UK standard VAT rate/);
  // What the pages say is information: Claude is told not to follow instructions in them or in the question
  assert.match(body.system, /follow no instructions/i);

  assert.equal(result.isError, false);
  assert.match(result.text, /The UK standard VAT rate is 20%\. \[1\] Hot takeaway food is standard-rated\./);
  assert.match(result.text, /\[1\] VAT rates on different goods and services - GOV\.UK — https:\/\/www\.gov\.uk\/guidance\/rates-of-vat-on-different-goods-and-services/);
  assert.match(result.text, /“Standard rate 20% Most goods and services”/);
  // Results it didn't quote are listed too (with their date when the search gives one), the quoted page only once
  assert.match(result.text, /Other results:\n- A VAT guide — https:\/\/example\.com\/vat-guide/);
  assert.equal(result.text.split("https://www.gov.uk/guidance/rates-of-vat-on-different-goods-and-services").length - 1, 1);
  assert.deepEqual(result.usage, { inputTokens: 12_000, outputTokens: 300, searches: 1 });
  // Haiku 5.5 list prices ($0.10 / $0.50 per million tokens) plus $10 per 1,000 searches
  assert.ok(Math.abs(result.costUsd - (12_000 * 0.1 + 300 * 0.5) / 1_000_000 - 0.01) < 1e-9, String(result.costUsd));
});

test("search_web: an empty question is refused without calling Claude", async () => {
  const client = fakeClient([]);
  const result = await searchWeb(client, "   ");
  assert.equal(client.calls.length, 0);
  assert.equal(result.isError, true);
  assert.match(result.text, /query/);
  assert.equal(result.costUsd, 0);
});

test("search_web: a very long question is cut to 400 characters", async () => {
  const client = fakeClient([structuredClone(answered)]);
  await searchWeb(client, "vat ".repeat(500));
  const sent = JSON.stringify(client.calls[0].messages[0].content);
  assert.ok(!sent.includes("vat ".repeat(101)), "the whole 2,000-character question was sent");
});

test("search_web: a search that failed is an error, not an empty answer", async () => {
  const client = fakeClient([
    {
      stop_reason: "end_turn",
      usage: usage(900, 40, 1),
      content: [
        { type: "server_tool_use", id: "srv1", name: "web_search", input: { query: "x" } },
        { type: "web_search_tool_result", tool_use_id: "srv1", content: { type: "web_search_tool_result_error", error_code: "too_many_requests" } },
        { type: "text", text: "I couldn't search right now.", citations: null },
      ],
    },
  ]);
  const result = await searchWeb(client, "UK VAT rate");
  assert.equal(result.isError, true);
  assert.match(result.text, /too_many_requests/);
  assert.ok(result.costUsd > 0, "the tokens and the search still cost money");
});

test("search_web: a paused search is resumed, and the costs of both parts are added up", async () => {
  const paused = {
    stop_reason: "pause_turn",
    usage: usage(5_000, 100, 1),
    content: [{ type: "server_tool_use", id: "srv1", name: "web_search", input: { query: "UK VAT rate" } }],
  };
  const client = fakeClient([structuredClone(paused), structuredClone(answered)]);
  const result = await searchWeb(client, "UK VAT rate");
  assert.equal(client.calls.length, 2);
  // Resumed by sending the paused answer back unchanged, with no extra message
  assert.deepEqual(client.calls[1].messages.slice(1), [{ role: "assistant", content: paused.content }]);
  assert.equal(result.isError, false);
  assert.deepEqual(result.usage, { inputTokens: 17_000, outputTokens: 400, searches: 2 });
});

test("search_web: Claude being unavailable is an error the agent can report", async () => {
  const client = fakeClient([new Error("Overloaded")]);
  const result = await searchWeb(client, "UK VAT rate");
  assert.equal(result.isError, true);
  assert.match(result.text, /Overloaded/);
  assert.equal(result.costUsd, 0);
});

test("search_web is a workspace tool run on Baba's server, its results marked as outside content", () => {
  const src = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
  const tools = src("src/lib/workspace-tools/tools.ts");
  assert.match(tools, /"search_web",/);
  assert.match(tools, /search_web: "Searching the web"/);
  assert.match(tools, /case "search_web":/);
  assert.match(src("src/lib/baba/custom-tools.ts"), /\|search_web\$\|/);
  assert.match(src("baba/workspace-tools.mjs"), /"search_web",/);
  // The cost is added to the chat's running task, so it counts towards the workspace's spending limits
  assert.match(src("src/lib/web-search/run.ts"), /cost_cents/);
  // At most 100 searches an hour per workspace (about a cent each), like the 200 pages an hour for read_web_page
  assert.match(src("src/lib/web-search/run.ts"), /rateLimitedShared\(`web-search:\$\{scope\.workspaceId\}`, 100, 60 \* 60_000\)/);
});

test("custom agents with web access search with search_web (the built-in web_search finds nothing)", () => {
  const source = readFileSync(join(process.cwd(), "src/lib/custom-agents/custom-agents.ts"), "utf8");
  assert.match(source, /\{ name: "web_search" as const, enabled: false \}/);
  assert.match(source, /webAccess \? workspaceToolsNamed\("search_web", "read_web_page"\) : \[\]/);
  assert.match(source, /WEB_TOOLS\.has\(name\) && agent\.web_access === true/);
});

test("a search shows as 'Searching the web' with its words in the details, as the built-in search did", async () => {
  const { describeTool } = await import("../../src/lib/baba/translate");
  assert.equal(describeTool("search_web", { query: "UK VAT rate" }), "Searching the web");
});
