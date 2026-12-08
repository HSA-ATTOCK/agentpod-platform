import assert from "node:assert/strict";
import { test } from "node:test";
import { compact, createHeyReachApi, describeSequence, errorText, HeyReachError, linkedInUrl, readLeads } from "../../src/lib/integrations/heyreach-api";
import { accountName, HEYREACH_NEEDS_APPROVAL, HEYREACH_TOOL_NAMES, heyreachApprovalSummary, heyreachLabel, heyreachPrecheck, webhookUrl } from "../../src/lib/integrations/heyreach";
import { trustOffer } from "../../src/lib/baba/trusted-actions";

type Call = { method: string; path: string; raw: string; query: Record<string, string>; body?: unknown; key: string | null };

/** A fake HeyReach: records every call and answers like the public API (X-API-KEY, { totalCount, items }). */
function fakeHeyReach(options: { failWith?: { path: string; status: number; body: string; times?: number } } = {}) {
  const calls: Call[] = [];
  let failures = options.failWith?.times ?? Infinity;
  const json = (status: number, data: unknown) => new Response(data === undefined ? "" : JSON.stringify(data), { status });
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname.replace(/^\/api\/public/, ""));
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const key = new Headers(init.headers).get("x-api-key");
    calls.push({ method: init.method ?? "GET", path, raw: url.pathname, query: Object.fromEntries(url.searchParams), body, key });
    if (key !== "good-key-123") return new Response("", { status: 401 });
    if (options.failWith && path === options.failWith.path && failures-- > 0) return new Response(options.failWith.body, { status: options.failWith.status });
    switch (path) {
      case "/auth/CheckApiKey":
        return json(200, undefined);
      case "/li_account/GetAll":
        return json(200, { totalCount: 2, items: [{ id: 11, firstName: "Ann", lastName: "Lee", isActive: true }, { id: 12, emailAddress: "bo@x.test", authIsValid: false }] });
      case "/campaign/GetAll":
        return json(200, { totalCount: 3, items: [{ id: 1, name: "Q1", status: "IN_PROGRESS", note: null, tags: [] }] });
      case "/campaign/StartCampaign":
        return json(200, undefined);
      case "/inbox/SendMessage":
        return json(200, undefined);
      default:
        return json(200, { ok: true });
    }
  };
  return { calls, fetch: fetchImpl as typeof fetch };
}

test("HeyReach client: key header, paths, methods and bodies follow the public API", async () => {
  const fake = fakeHeyReach();
  const api = createHeyReachApi("good-key-123", { fetch: fake.fetch, baseUrl: "https://hr.test/api/public" });
  await api.checkKey();
  const campaigns = await api.campaigns({ limit: 500, keyword: "Q", statuses: ["PAUSED"] });
  assert.equal(campaigns.totalCount, 3);
  await api.conversation(11, "conv/a b");
  await api.startCampaign(5);
  await api.updateWebhook(9, { isActive: false, webhookUrl: undefined });
  await api.deleteListLeadsByUrl(4, ["https://www.linkedin.com/in/x"]);
  await api.listLeads({ listId: 4, limit: 5000 });
  await api.conversations({ filters: { seen: false } });

  const [check, list, chat, start, hook, del, leads, inbox] = fake.calls;
  assert.ok(fake.calls.every((c) => c.key === "good-key-123"));
  assert.deepEqual([check.method, check.path], ["GET", "/auth/CheckApiKey"]);
  assert.deepEqual([list.method, list.path, list.body], ["POST", "/campaign/GetAll", { offset: 0, limit: 100, keyword: "Q", statuses: ["PAUSED"] }]);
  assert.equal(chat.raw, "/api/public/inbox/GetChatroom/11/conv%2Fa%20b", "IDs are escaped in the path");
  assert.deepEqual([start.method, start.path, start.query, start.body], ["POST", "/campaign/StartCampaign", { campaignId: "5" }, undefined]);
  assert.deepEqual([hook.method, hook.query, hook.body], ["PATCH", { webhookId: "9" }, { isActive: false }]);
  assert.deepEqual([del.method, del.path, del.body], ["DELETE", "/list/DeleteLeadsFromListByProfileUrl", { listId: 4, profileUrls: ["https://www.linkedin.com/in/x"] }]);
  assert.equal((leads.body as { limit: number }).limit, 1000, "lead lists page up to 1000");
  assert.deepEqual(inbox.body, { offset: 0, limit: 50, filters: { seen: false } });
});

test("HeyReach client: clear errors; reads retry once, sends never do", async () => {
  const bad = createHeyReachApi("wrong", { fetch: fakeHeyReach().fetch, baseUrl: "https://hr.test/api/public" });
  await assert.rejects(bad.checkKey(), (e: HeyReachError) => e.status === 401 && /didn't accept the API key/.test(e.message));

  const flaky = fakeHeyReach({ failWith: { path: "/campaign/GetAll", status: 502, body: "bad gateway", times: 1 } });
  const api = createHeyReachApi("good-key-123", { fetch: flaky.fetch, baseUrl: "https://hr.test/api/public", retryWaitMs: 1 });
  assert.equal((await api.campaigns()).totalCount, 3);
  assert.equal(flaky.calls.filter((c) => c.path === "/campaign/GetAll").length, 2);

  const down = fakeHeyReach({ failWith: { path: "/inbox/SendMessage", status: 503, body: "" } });
  const api2 = createHeyReachApi("good-key-123", { fetch: down.fetch, baseUrl: "https://hr.test/api/public", retryWaitMs: 1 });
  await assert.rejects(api2.sendMessage({ message: "Hi", conversationId: "c1", linkedInAccountId: 11 }), /problem on its side/);
  assert.equal(down.calls.length, 1, "a message is never sent twice");

  assert.equal(errorText(400, JSON.stringify({ errorMessage: "The campaign you are trying to resume is not paused, finished or failed." })), "HeyReach said: The campaign you are trying to resume is not paused, finished or failed.");
  assert.equal(errorText(422, JSON.stringify({ errors: { Name: ["Required"], ListId: ["Must be a USER_LIST"] } })), "HeyReach said: Name: Required. ListId: Must be a USER_LIST");
  assert.match(errorText(429, ""), /300 requests a minute/);
});

test("Leads from Baba become HeyReach's shape; leads without a LinkedIn address are refused", () => {
  assert.equal(linkedInUrl("linkedin.com/in/jane-doe/"), "https://www.linkedin.com/in/jane-doe");
  assert.equal(linkedInUrl("https://uk.linkedin.com/in/jane"), "https://www.linkedin.com/in/jane");
  assert.equal(linkedInUrl("https://www.linkedin.com/sales/lead/ACwAA123,NAME"), "https://www.linkedin.com/sales/lead/ACwAA123,NAME");
  assert.equal(linkedInUrl("https://www.linkedin.com/company/acme"), "");
  assert.equal(linkedInUrl("https://evil.test/in/jane"), "");
  assert.equal(linkedInUrl("https://linkedin.com.evil.test/in/jane"), "");

  const { leads, problems } = readLeads([
    { profile_url: "linkedin.com/in/jane", first_name: "Jane", company: "Acme", email: "jane@acme.test", custom_fields: { icebreaker: "Loved your talk", "bad name": "x", n: 3 } },
    { first_name: "NoUrl" },
    { profile_url: "https://example.com/jane" },
  ]);
  assert.deepEqual(leads, [
    { profileUrl: "https://www.linkedin.com/in/jane", firstName: "Jane", companyName: "Acme", emailAddress: "jane@acme.test", customUserFields: [{ name: "icebreaker", value: "Loved your talk" }, { name: "n", value: "3" }] },
  ]);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /Lead 2 \(NoUrl\)/);
  assert.match(readLeads([]).problems[0], /at least one lead/);
});

test("Campaign steps are checked and described in plain words for the approval card", () => {
  const good = {
    nodeType: "CONNECTION_REQUEST",
    actionDelay: 3,
    actionDelayUnit: "HOUR",
    payload: { messages: [""] },
    conditionalNode: {
      nodeType: "MESSAGE",
      actionDelay: 1,
      actionDelayUnit: "DAY",
      payload: { messages: ["Thanks for connecting, {FIRST_NAME}!"], fallbackMessage: "Thanks for connecting!" },
      conditionalNode: { nodeType: "END", actionDelay: 0, actionDelayUnit: "HOUR" },
      unconditionalNode: { nodeType: "LIKE_POST", actionDelay: 2, actionDelayUnit: "DAY", unconditionalNode: { nodeType: "END", actionDelay: 1, actionDelayUnit: "DAY" } },
    },
    unconditionalNode: { nodeType: "END", actionDelay: 3, actionDelayUnit: "DAY" },
  };
  const { lines, problems } = describeSequence(good);
  assert.deepEqual(problems, []);
  assert.deepEqual(lines, [
    "after 3 hours: Connection request (no note)",
    '  if accepted → after 1 day: Message "Thanks for connecting, {FIRST_NAME}!"',
    "    if they reply → End",
    "    if no reply → after 2 days: Like their latest post",
    "    then after 1 day: End",
    "  if not accepted → after 3 days: End",
  ]);

  const bad = describeSequence({ nodeType: "MESSAGE", actionDelay: 1, actionDelayUnit: "WEEK", payload: { messages: ["Hi {FIRST_NAME}"] }, conditionalNode: { nodeType: "END", actionDelayUnit: "HOUR" } });
  assert.equal(bad.problems.length, 3);
  assert.match(bad.problems.join("\n"), /HOUR or DAY/);
  assert.match(bad.problems.join("\n"), /fallbackMessage/);
  assert.match(bad.problems.join("\n"), /if no reply: missing step/);
  assert.match(describeSequence("nope").problems[0], /missing step/);
});

test("HeyReach tools: every change waits for approval, is never trusted, and the card says what goes out", () => {
  for (const name of ["heyreach_send_message", "heyreach_campaign_build", "heyreach_campaign_control", "heyreach_leads", "heyreach_manage"]) {
    assert.ok(HEYREACH_NEEDS_APPROVAL.has(name), name);
    assert.equal(trustOffer(name, { campaign_id: 1, domain: "x.test" }), null, `${name} is never a trusted action`);
  }
  assert.ok(!HEYREACH_NEEDS_APPROVAL.has("heyreach_read") && HEYREACH_TOOL_NAMES.has("heyreach_read"));

  assert.equal(
    heyreachApprovalSummary("heyreach_send_message", { account_id: 11, conversation_id: "c1", message: "Hi Jane, does Tuesday work?" }),
    'Send this LinkedIn message from sender account 11 in conversation c1: "Hi Jane, does Tuesday work?"',
  );
  assert.match(heyreachApprovalSummary("heyreach_campaign_control", { campaign_id: 7, action: "start" }), /^Start HeyReach campaign 7: it begins sending/);
  assert.match(heyreachApprovalSummary("heyreach_campaign_build", { name: "Q2", list_id: 4, account_ids: [11], sequence: { nodeType: "END", actionDelayUnit: "DAY" } }), /as a DRAFT [^]*name "Q2"; lead list 4; senders 11; steps:\nEnd/);
  assert.match(
    heyreachApprovalSummary("heyreach_leads", { action: "add_to_campaign", campaign_id: 7, leads: [{ first_name: "Jane", last_name: "Doe" }, { profile_url: "https://www.linkedin.com/in/bo" }] }),
    /^Add 2 leads to HeyReach campaign 7 \(Jane Doe, https:\/\/www.linkedin.com\/in\/bo\)\. A running campaign starts contacting them/,
  );
  assert.match(heyreachApprovalSummary("heyreach_manage", { action: "create_webhook", event_type: "MESSAGE_REPLY_RECEIVED", url: "https://hooks.test/a" }), /from all campaigns \(with the lead's details\) to https:\/\/hooks.test\/a/);
  assert.equal(heyreachLabel("heyreach_read", { what: "inbox" }), "Reading the HeyReach inbox");
  assert.equal(heyreachLabel("heyreach_campaign_control", { action: "pause" }), "Pausing a HeyReach campaign");

  assert.equal(accountName({ id: 3, firstName: "Ann", lastName: "Lee" }), "Ann Lee");
  assert.equal(accountName({ id: 3 }), "account 3");
  assert.equal(webhookUrl("https://hooks.zapier.test/x"), "https://hooks.zapier.test/x");
  for (const bad of ["http://hooks.test/x", "https://localhost/x", "https://10.0.0.1/x", "https://u:p@hooks.test/", "https://box.internal/x"]) assert.equal(webhookUrl(bad), "", bad);
});

test("Changes that can't work go back to Baba before anyone is asked to approve them", () => {
  assert.equal(heyreachPrecheck("heyreach_send_message", { account_id: 11, conversation_id: "c1", message: "Hi" }), null);
  assert.match(heyreachPrecheck("heyreach_send_message", { profile_url: "https://www.linkedin.com/in/new", message: "Hi" }) ?? "", /only reply in an existing conversation/);
  assert.match(heyreachPrecheck("heyreach_campaign_build", { name: "Q2", list_id: 4, account_ids: [11], sequence: { nodeType: "MESSAGE" } }) ?? "", /sequence needs fixing/);
  assert.match(heyreachPrecheck("heyreach_campaign_build", { name: "Q2" }) ?? "", /To create a campaign give name, list_id/);
  assert.equal(heyreachPrecheck("heyreach_campaign_build", { campaign_id: 7, account_ids: [11, 12] }), null);
  assert.match(heyreachPrecheck("heyreach_campaign_control", { campaign_id: 7, action: "delete" }) ?? "", /start.*pause.*resume/);
  assert.match(heyreachPrecheck("heyreach_leads", { action: "add_to_campaign", campaign_id: 7, leads: [{ first_name: "No link" }] }) ?? "", /LinkedIn profile address/);
  assert.match(heyreachPrecheck("heyreach_manage", { action: "create_webhook", url: "http://hooks.test/a", event_type: "MESSAGE_SENT" }) ?? "", /public https/);
  assert.match(heyreachPrecheck("heyreach_manage", { action: "create_webhook", url: "https://hooks.test/a", event_type: "EVERYTHING" }) ?? "", /event_type must be one of/);
  assert.equal(heyreachPrecheck("heyreach_manage", { action: "create_webhook", url: "https://hooks.test/a", event_type: "message_sent" }), null);
  assert.equal(heyreachPrecheck("heyreach_read", {}), null);
});

test("compact drops empty values to save tokens", () => {
  assert.deepEqual(compact({ a: 1, b: null, c: "", d: [], e: {}, f: { g: null, h: [null, 2] } }), { a: 1, f: { h: [null, 2] } });
});
