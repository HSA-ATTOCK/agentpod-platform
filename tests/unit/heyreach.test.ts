import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { compact, createHeyReachApi, createHeyReachOrgApi, describeSequence, errorText, HeyReachError, linkedInUrl, maskKeys, readLeads } from "../../src/lib/integrations/heyreach-api";
import {
  accountName,
  blockedCompanies,
  blockedPeople,
  fieldsFrom,
  headersFrom,
  HEYREACH_NEEDS_APPROVAL,
  HEYREACH_TOOL_NAMES,
  heyreachApprovalSummary,
  heyreachLabel,
  heyreachPrecheck,
  permissionsFrom,
  webhookUrl,
} from "../../src/lib/integrations/heyreach";
import { trustOffer } from "../../src/lib/baba/trusted-actions";

type Call = { method: string; path: string; raw: string; query: Record<string, string>; body?: unknown; key: string | null };

/** A fake HeyReach: records every call and answers like the public API (X-API-KEY, { totalCount, items }). */
function fakeHeyReach(options: { failWith?: { path: string; status: number; body: string; times?: number }; missing?: string[] } = {}) {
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
    if (options.missing?.includes(path)) return new Response("", { status: 404 });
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
  assert.ok(!HEYREACH_NEEDS_APPROVAL.has("heyreach_org_read") && HEYREACH_TOOL_NAMES.has("heyreach_org_read"));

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

test("HeyReach client: the newer workspace endpoints use the right paths, methods and bodies", async () => {
  const fake = fakeHeyReach();
  const api = createHeyReachApi("good-key-123", { fetch: fake.fetch, baseUrl: "https://hr.test/api/public" });
  await api.accountStatus(11);
  await api.removeAccount(11, true);
  await api.updateProxy(11, "US");
  await api.createFromTemplate({ name: "Copy", linkedInUserListId: 4, campaignIdForTemplate: 7, linkedInAccountIds: [11] });
  await api.removeCampaignAccounts(7, [12]);
  await api.updateCampaignLeadFields(7, "https://www.linkedin.com/in/jane", { icebreaker: "Hi", old: null });
  await api.conversationsV3({ limit: 500, cursor: "abc", filters: { seen: false } });
  await api.blacklistLeads([{ profileUrl: "https://www.linkedin.com/in/x" }]);
  await api.unblacklistCompanies([3, 4]);
  await api.enrichEmailJob(55);
  await api.voices("FEMALE");
  await api.elevenLabsVoices({ limit: 900, search: "warm" });
  await api.statsByCampaign({ startDate: "a", endDate: "b" });
  const c = fake.calls;
  assert.deepEqual([c[0].method, c[0].path], ["GET", "/li_account/GetAccountStatus/11"]);
  assert.deepEqual([c[1].method, c[1].path, c[1].body], ["DELETE", "/li_account/RemoveAccount/11", { force: true }]);
  assert.deepEqual(c[2].body, { accountId: 11, proxyCountryCode: "US" });
  assert.deepEqual([c[3].path, c[3].body], ["/campaign/CreateCampaignFromTemplate", { name: "Copy", linkedInUserListId: 4, campaignIdForTemplate: 7, linkedInAcccountIdsForCampaign: [11] }], "HeyReach's own three-c spelling");
  assert.deepEqual([c[4].path, c[4].body], ["/campaign/RemoveLinkedInAccountsFromCampaign", { campaignId: 7, linkedInAccountIds: [12] }]);
  assert.deepEqual([c[5].method, c[5].path, c[5].body], ["PATCH", "/campaign/UpdateLeadCustomFields/campaigns/7/leads/custom-fields", { leadMemberIdOrUrl: "https://www.linkedin.com/in/jane", customFields: { icebreaker: "Hi", old: null } }]);
  assert.deepEqual([c[6].path, c[6].body], ["/inbox/GetConversationsV3", { limit: 100, cursor: "abc", filters: { seen: false } }]);
  assert.deepEqual([c[7].path, c[7].body], ["/blacklist/AddLeads", { leads: [{ profileUrl: "https://www.linkedin.com/in/x" }] }]);
  assert.deepEqual([c[8].path, c[8].body], ["/blacklist/RemoveCompanies", { ids: [3, 4] }]);
  assert.deepEqual([c[9].method, c[9].path], ["GET", "/enrichment/enrich-email/check-job/55"]);
  assert.deepEqual([c[10].path, c[10].query], ["/voice/GetVoices", { gender: "FEMALE" }]);
  assert.deepEqual(c[11].query, { offset: "0", limit: "500", search: "warm" }, "ElevenLabs voices page up to 500");
  assert.deepEqual(c[12].body, { startDate: "a", endDate: "b", accountIds: [], campaignIds: [] });
});

test("HeyReach client: falls back to the older add-leads endpoints only when the V2 one doesn't exist", async () => {
  const old = fakeHeyReach({ missing: ["/campaign/AddLeadsToCampaignV2", "/list/AddLeadsToListV2"] });
  const api = createHeyReachApi("good-key-123", { fetch: old.fetch, baseUrl: "https://hr.test/api/public" });
  await api.addLeadsToCampaign({ campaignId: 7, accountLeadPairs: [{ lead: { profileUrl: "https://www.linkedin.com/in/x" } }] });
  await api.addLeadsToList(4, [{ profileUrl: "https://www.linkedin.com/in/x" }]);
  assert.deepEqual(
    old.calls.map((c) => c.path),
    ["/campaign/AddLeadsToCampaignV2", "/campaign/AddLeadsToCampaign", "/list/AddLeadsToListV2", "/list/AddLeadsToList"],
  );
  const refused = fakeHeyReach({ failWith: { path: "/campaign/AddLeadsToCampaignV2", status: 400, body: '{"errorMessage":"Campaign is not active"}' } });
  const api2 = createHeyReachApi("good-key-123", { fetch: refused.fetch, baseUrl: "https://hr.test/api/public" });
  await assert.rejects(api2.addLeadsToCampaign({ campaignId: 7, accountLeadPairs: [] }), /Campaign is not active/);
  assert.equal(refused.calls.length, 1, "a refusal is not retried on the old endpoint (no double adding)");
});

test("HeyReach organisation client: management paths, bodies and the seat limit shape", async () => {
  const fake = fakeHeyReach();
  const org = createHeyReachOrgApi("good-key-123", { fetch: fake.fetch, baseUrl: "https://hr.test/api/public" });
  await org.workspaces({ offset: 10, limit: 20 });
  await org.createWorkspace("Client A", 5);
  await org.updateWorkspace(3, { seatsLimit: 8 });
  await org.updateWorkspace(3, { seatsLimit: null, workspaceName: "B" });
  await org.createApiKey(3, "PUBLIC");
  await org.inviteMembers("boss@agency.test", ["a@b.test"], [3], { viewCampaigns: true });
  await org.deleteLinkedInAccount(11, true);
  await org.moveLinkedInAccount(11, 4);
  await org.workspaceUsers(3, { role: "MEMBER" });
  const c = fake.calls;
  assert.deepEqual([c[0].method, c[0].path, c[0].query], ["GET", "/management/organizations/workspaces", { Offset: "10", Limit: "20" }]);
  assert.deepEqual([c[1].method, c[1].body], ["POST", { workspaceName: "Client A", seatsLimit: 5 }]);
  assert.deepEqual([c[2].method, c[2].path, c[2].body], ["PATCH", "/management/organizations/workspaces/3", { seatsLimit: { value: 8 } }]);
  assert.deepEqual(c[3].body, { workspaceName: "B", seatsLimit: null });
  assert.deepEqual([c[4].path, c[4].body], ["/management/organizations/api-keys/workspaces/3", { apiKeyType: "PUBLIC" }]);
  assert.deepEqual([c[5].path, c[5].body], ["/management/organizations/users/invite/members", { inviterEmail: "boss@agency.test", emails: ["a@b.test"], workspaceIds: [3], permissions: { viewCampaigns: true } }]);
  assert.deepEqual([c[6].method, c[6].path, c[6].body], ["DELETE", "/management/organizations/linkedin-accounts/11", { forceDelete: true }]);
  assert.deepEqual([c[7].path, c[7].body], ["/management/organizations/linkedin-accounts/MoveToWorkspace", { linkedInAccountId: 11, workspaceId: 4 }]);
  assert.deepEqual([c[8].path, c[8].body], ["/management/organizations/users/workspaces/3", { offset: 0, limit: 50, role: "MEMBER" }]);
});

test("Every endpoint in HeyReach's published API collection is in Baba's client", () => {
  // From the published clients of HeyReach's public API collection (84 endpoints) plus the voice reads.
  const endpoints = `GET /auth/CheckApiKey · POST /campaign/GetAll · GET /campaign/GetById · POST /campaign/Pause · POST /campaign/Resume · POST /campaign/StartCampaign
  POST /campaign/Create · POST /campaign/CreateCampaignFromTemplate · POST /campaign/UpdateSettings · POST /campaign/UpdateSchedule · POST /campaign/UpdateAccounts
  POST /campaign/AddLinkedInAccountsToCampaign · POST /campaign/RemoveLinkedInAccountsFromCampaign · POST /campaign/UpdateSequence · GET /campaign/GetCampaignSequence
  GET /campaign/GetCampaignSequenceV2 · POST /campaign/AddLeadsToCampaignV2 · POST /campaign/AddLeadsToCampaign · POST /campaign/StopLeadInCampaign · POST /campaign/GetLeadsFromCampaign
  POST /campaign/GetCampaignsForLead · PATCH /campaign/UpdateLeadCustomFields/campaigns/ · POST /inbox/GetConversationsV2 · POST /inbox/GetConversationsV3 · GET /inbox/GetChatroom/
  POST /inbox/SendMessage · POST /inbox/SetSeenStatus · POST /li_account/GetAll · GET /li_account/GetById · GET /li_account/GetAccountStatus/ · POST /li_account/Reconnect
  POST /li_account/ReloginSalesNavigator · POST /li_account/ReloginRecruiter · POST /li_account/Resync · GET /li_account/GetProxyCountries · POST /li_account/UpdateProxy
  POST /li_account/UpdateInboxConfiguration · DELETE /li_account/RemoveAccount/ · POST /list/GetAll · GET /list/GetById · POST /list/CreateEmptyList · POST /list/GetLeadsFromList
  POST /list/GetCompaniesFromList · POST /list/AddLeadsToListV2 · POST /list/AddLeadsToList · DELETE /list/DeleteLeadsFromList · DELETE /list/DeleteLeadsFromListByProfileUrl
  POST /list/GetListsForLead · PATCH /list/UpdateLeadCustomFields/lists/ · POST /lead/GetLead · POST /lead/AddTags · POST /lead/ReplaceTags · POST /lead/GetTags · POST /lead_tags/CreateTags
  POST /blacklist/GetLeads · POST /blacklist/AddLeads · POST /blacklist/RemoveLeads · POST /blacklist/GetCompanies · POST /blacklist/AddCompanies · POST /blacklist/RemoveCompanies
  POST /enrichment/enrich-email · GET /enrichment/enrich-email/check-job/ · POST /stats/GetOverallStats · POST /stats/GetOverallStatsByCampaign · POST /MyNetwork/GetMyNetworkForSender
  POST /MyNetwork/IsConnection · POST /webhooks/CreateWebhook · GET /webhooks/GetWebhookById · POST /webhooks/GetAllWebhooks · PATCH /webhooks/UpdateWebhook · DELETE /webhooks/DeleteWebhook
  GET /management/organizations/workspaces · POST /management/organizations/workspaces · PATCH /management/organizations/workspaces/ · GET /management/organizations/api-keys/workspaces/
  POST /management/organizations/api-keys/workspaces/ · POST /management/organizations/users · GET /management/organizations/users/ · POST /management/organizations/users/workspaces/
  POST /management/organizations/users/invite/admins · POST /management/organizations/users/invite/managers · POST /management/organizations/users/invite/members
  POST /management/organizations/linkedin-accounts · DELETE /management/organizations/linkedin-accounts/ · POST /management/organizations/linkedin-accounts/MoveToWorkspace
  GET /voice/GetVoices · GET /voice/GetVoiceUsage/ · GET /voice/GetSenderVoice/ · GET /voice/GetStaticClips · GET /voice/GetStaticClip/ · GET /voice/GetElevenLabsConnection · GET /voice/GetElevenLabsVoices`
    .split(/·|\n/)
    .map((e) => e.trim())
    .filter(Boolean);
  assert.equal(endpoints.length, 92);
  const source = readFileSync(new URL("../../src/lib/integrations/heyreach-api.ts", import.meta.url), "utf8").replace(/\$\{[^}]+\}/g, "");
  const missing = endpoints.filter((e) => {
    const [method, path] = e.split(" ");
    // A call with this method whose path starts with the endpoint's (path parameters are filled in)
    return !new RegExp(`"${method}", [\`"]${path.replace(/[/.]/g, "\\$&")}`).test(source);
  });
  assert.deepEqual(missing, []);
});

test("Organisation answers never show API keys to the AI", () => {
  const answer = { items: [{ id: 1, apiKey: "hr_live_ABCDEFGH12345678", apiKeyType: "PUBLIC", keyword: "sales", created: "2026-12-01" }], apiKeys: [{ value: "zzzzzzzzzzzzzzzz9999zz" }] };
  assert.deepEqual(maskKeys(answer), { items: [{ id: 1, apiKey: "••••5678", apiKeyType: "PUBLIC", keyword: "sales", created: "2026-12-01" }], apiKeys: [{ value: "zzzzzzzzzzzzzzzz9999zz" }] });
  assert.deepEqual((maskKeys(answer, true) as typeof answer).apiKeys, [{ value: "••••99zz" }], "strict: any long key-looking text is hidden");
  assert.equal(maskKeys("hr_live_ABCDEFGH12345678"), "••••5678", "a bare key answer");
  assert.equal((maskKeys({ link: "https://app.heyreach.io/invite?x=1", name: "Client A" }, true) as { link: string }).link, "https://app.heyreach.io/invite?x=1", "links and names stay");
});

test("New inputs are checked: custom fields, permissions, blacklist entries and webhook headers", () => {
  assert.deepEqual(fieldsFrom({ icebreaker: "Hi", n: 3, gone: null, empty: "", "  ": "x", nested: { a: 1 } }), { icebreaker: "Hi", n: "3", gone: null, empty: null, nested: null });
  assert.deepEqual(fieldsFrom('{"a":"b"}'), { a: "b" });
  assert.deepEqual(permissionsFrom({ viewCampaigns: true, "bad key": true, viewLeadLists: "yes" }), { viewCampaigns: true });
  assert.deepEqual(blockedPeople([{ profile_url: "linkedin.com/in/x" }, { email: "not-an-email" }, { name: "Jo Bloggs", email: "jo@x.test" }]), [
    { profileUrl: "https://www.linkedin.com/in/x" },
    { email: "jo@x.test", fullName: "Jo Bloggs" },
  ]);
  assert.deepEqual(blockedCompanies([{ url: "https://www.linkedin.com/company/acme/" }, { url: "https://acme.test" }, { name: "Globex" }]), [{ url: "https://www.linkedin.com/company/acme/" }, { name: "Globex" }]);
  assert.deepEqual(headersFrom([{ name: "X-Source", value: "baba" }]), { headers: [{ name: "X-Source", value: "baba" }], problem: null });
  assert.match(headersFrom([{ name: "Authorization", value: "Bearer x" }]).problem ?? "", /secret/);
  assert.match(headersFrom([{ name: "X-Hook", value: "a8f3k29dk3m4n5b6v7c8x9" }]).problem ?? "", /secret/, "a key-looking value under any name");
  assert.match(headersFrom({ "bad header": "x" }).problem ?? "", /valid header name/);
});

test("New HeyReach changes: approval cards say what happens, and impossible ones are stopped first", () => {
  assert.match(heyreachApprovalSummary("heyreach_senders", { action: "remove", account_id: 11, force: true }), /^REMOVE LinkedIn sender 11 .*running campaigns first/);
  assert.match(heyreachApprovalSummary("heyreach_campaign_build", { name: "Copy", list_id: 4, account_ids: [11], template_campaign_id: 7 }), /copying the steps and schedule of campaign 7/);
  assert.match(heyreachApprovalSummary("heyreach_campaign_build", { campaign_id: 7, add_account_ids: [12] }), /add senders 12/);
  assert.match(heyreachApprovalSummary("heyreach_leads", { action: "update_custom_fields", campaign_id: 7, profile_url: "https://www.linkedin.com/in/j", custom_fields: { icebreaker: "Hi", old: null } }), /icebreaker = "Hi", delete old/);
  assert.match(heyreachApprovalSummary("heyreach_manage", { action: "blacklist_people", people: [{ email: "jo@x.test" }] }), /Blacklist 1 person .*jo@x.test/);
  assert.match(heyreachApprovalSummary("heyreach_org_manage", { action: "invite_admins", emails: ["a@b.test"], inviter_email: "me@b.test" }), /ORGANISATION ADMINS .*a@b.test/);
  assert.match(heyreachApprovalSummary("heyreach_org_manage", { action: "create_api_key", workspace_id: 3 }), /PUBLIC API key for HeyReach workspace 3.*won't show it/);
  assert.match(heyreachApprovalSummary("heyreach_org_manage", { action: "update_workspace", workspace_id: 3, seats_limit: 0 }), /remove its seat limit/);
  assert.equal(heyreachLabel("heyreach_org_read", { what: "api_keys" }), "Listing a HeyReach workspace's API keys (hidden)");

  assert.match(heyreachPrecheck("heyreach_senders", { action: "set_proxy", account_id: 11, country_code: "USA" }) ?? "", /two letters/);
  assert.match(heyreachPrecheck("heyreach_senders", { action: "explode", account_id: 11 }) ?? "", /action must be one of/);
  assert.match(heyreachPrecheck("heyreach_campaign_build", { name: "C", list_id: 4, account_ids: [11], template_campaign_id: 7, schedule: { timeZoneId: "Europe/London" } }) ?? "", /copied from that campaign/);
  assert.match(heyreachPrecheck("heyreach_campaign_build", { add_account_ids: [12] }) ?? "", /give its campaign_id/);
  assert.match(heyreachPrecheck("heyreach_leads", { action: "update_custom_fields", campaign_id: 7, list_id: 4, profile_url: "https://www.linkedin.com/in/j", custom_fields: { a: "b" } }) ?? "", /not both/);
  assert.match(heyreachPrecheck("heyreach_manage", { action: "create_webhook", url: "https://hooks.test/a", event_type: "MESSAGE_SENT", custom_headers: [{ name: "X-Api-Key", value: "k" }] }) ?? "", /secret/);
  assert.match(heyreachPrecheck("heyreach_org_manage", { action: "invite_members", inviter_email: "me@b.test", emails: ["a@b.test"], workspace_ids: [3] }) ?? "", /permissions/);
  assert.match(heyreachPrecheck("heyreach_org_manage", { action: "invite_admins", emails: ["a@b.test"] }) ?? "", /inviter_email/);
  assert.match(heyreachPrecheck("heyreach_org_manage", { action: "create_api_key", workspace_id: 3, key_type: "ROOT" }) ?? "", /PUBLIC, N8N, MAKE, ZAPIER, MCP/);
  assert.equal(heyreachPrecheck("heyreach_org_manage", { action: "move_sender", account_id: 11, workspace_id: 4 }), null);
});
