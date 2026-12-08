import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { audioType, createHeyReachApi, describeSequence, sequenceV2 } from "../../src/lib/integrations/heyreach-api";
import { HEYREACH_CARD_TOOLS, HEYREACH_NEEDS_APPROVAL, HEYREACH_TOOL_NAMES, heyreachApprovalSummary, heyreachLabel, heyreachPrecheck, hideApiKeys, linkedInLoginProblem, permissionsFrom } from "../../src/lib/integrations/heyreach";
import { heyreachTools, HEYREACH_RULES } from "../../baba/heyreach-tools.mjs";
import { trustOffer } from "../../src/lib/baba/trusted-actions";

type Call = { method: string; path: string; query: Record<string, string>; body?: unknown; form?: Record<string, string>; fileName?: string; fileType?: string };

/** A fake HeyReach that also records multipart uploads and answers the voice-message audio as bytes. */
function fake() {
  const calls: Call[] = [];
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname.replace(/^\/api\/public/, ""));
    const call: Call = { method: init.method ?? "GET", path, query: Object.fromEntries(url.searchParams) };
    if (typeof init.body === "string") call.body = JSON.parse(init.body);
    if (init.body instanceof FormData) {
      call.form = {};
      for (const [k, v] of init.body.entries()) {
        if (typeof v === "string") call.form[k] = v;
        else {
          call.fileName = (v as File).name;
          call.fileType = v.type;
        }
      }
    }
    calls.push(call);
    if (path.startsWith("/inbox/GetVoiceMessageAudio/")) return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "audio/mpeg" } });
    if (path === "/voice/UploadStaticClip") return Response.json({ clipId: 77, durationMs: 12000 });
    if (path === "/voice/CreateCustomVoice") return Response.json({ voice: null, warnings: [{ code: "NOISE", message: "Background noise" }] });
    return Response.json({ ok: true });
  };
  return { calls, api: createHeyReachApi("good-key-123", { fetch: fetchImpl as typeof fetch, baseUrl: "https://hr.test/api/public" }) };
}

const audio = { bytes: new Uint8Array([9, 9, 9]), fileName: "me.m4a", contentType: "audio/mp4" };

test("Voice client: uploads are multipart with the file, writes use the documented methods", async () => {
  const { calls, api } = fake();
  const warned = await api.createCustomVoice({ audio, name: "Arif", gender: "MALE", source: "UPLOADED", clientRequestId: "0b6f0c55-3f7d-4b0e-9a55-0d9d1c4e2a11", consentConfirmed: true });
  assert.equal(warned.voice, null, "warnings come back instead of a voice");
  const clip = await api.uploadStaticClip({ audio, name: "Intro", ignoreSoftWarnings: true });
  assert.equal(clip.clipId, 77);
  await api.deleteCustomVoice(5);
  await api.setSenderVoice(11, { customVoiceId: 5 });
  await api.removeSenderVoice(11);
  await api.setSenderVoices([{ accountId: 11, predefinedVoiceId: 2, genderOverride: "FEMALE" }]);
  await api.refreshElevenLabs();
  const sound = await api.voiceMessageAudio(11, "conv 1", "msg/2");

  const [clone, upload, del, set, remove, bulk, refresh, voice] = calls;
  assert.deepEqual([clone.method, clone.path, clone.fileName, clone.fileType], ["POST", "/voice/CreateCustomVoice", "me.m4a", "audio/mp4"]);
  assert.deepEqual(clone.form, { name: "Arif", gender: "MALE", source: "UPLOADED", clientRequestId: "0b6f0c55-3f7d-4b0e-9a55-0d9d1c4e2a11", consentConfirmed: "true" });
  assert.deepEqual([upload.path, upload.form, upload.query], ["/voice/UploadStaticClip", { name: "Intro" }, { ignoreSoftWarnings: "true" }], "ignoreSoftWarnings is a query parameter here");
  assert.deepEqual([del.method, del.path], ["DELETE", "/voice/DeleteCustomVoice/5"]);
  assert.deepEqual([set.method, set.path, set.body], ["PUT", "/voice/SetSenderVoice/11", { customVoiceId: 5 }]);
  assert.deepEqual([remove.method, remove.path], ["DELETE", "/voice/RemoveSenderVoice/11"]);
  assert.deepEqual([bulk.path, bulk.body], ["/voice/BulkCommit", { assignments: [{ accountId: 11, predefinedVoiceId: 2, genderOverride: "FEMALE" }] }]);
  assert.deepEqual([refresh.method, refresh.path], ["POST", "/voice/RefreshElevenLabsLibrary"]);
  assert.deepEqual([voice.method, voice.path], ["GET", "/inbox/GetVoiceMessageAudio/11/conv 1/msg/2"]);
  assert.deepEqual([[...sound.bytes], sound.contentType], [[1, 2, 3, 4], "audio/mpeg"]);
});

test("LinkedIn login client: Connect, cookies, PIN, own proxy and the 0-based network page", async () => {
  const { calls, api } = fake();
  await api.connectAccount({ username: "a@b.test", password: "pw", proxyCountryCode: "US", inboxScrapeMode: "HeyReachOnly" });
  await api.connectWithCookies({ cookies: [{ name: "li_at", value: "x", domain: ".linkedin.com", path: "/" }], customProxy: { host: "p.test", port: 8080, username: "u", password: "p" } });
  await api.submitPin(11, "123456");
  await api.updateProxyCustom(11, { host: "p.test", port: 8080, username: "u", password: "p" });
  await api.accountProxy(11);
  await api.network({ senderId: 11, pageNumber: 0 });
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    ["POST /li_account/Connect", "POST /li_account/ConnectWithCookies", "POST /li_account/SubmitPin", "POST /li_account/UpdateProxy", "GET /li_account/GetAccountProxy/11", "POST /MyNetwork/GetMyNetworkForSender"],
  );
  assert.deepEqual(calls[0].body, { username: "a@b.test", password: "pw", proxyCountryCode: "US", inboxScrapeMode: "HeyReachOnly" });
  assert.deepEqual(calls[2].body, { accountId: 11, pin: "123456" });
  assert.equal((calls[5].body as { pageNumber: number }).pageNumber, 0, "HeyReach's first page is 0");
});

test("The LinkedIn login form's inputs are checked before anything goes to HeyReach", () => {
  const ok = { how: "password" as const, email: "a@b.test", password: "pw", country: "US" };
  assert.equal(linkedInLoginProblem(ok), null);
  assert.match(linkedInLoginProblem({ ...ok, email: "nope" }) ?? "", /email/);
  assert.match(linkedInLoginProblem({ ...ok, password: "" }) ?? "", /password/);
  assert.match(linkedInLoginProblem({ ...ok, country: undefined }) ?? "", /proxy country/);
  assert.match(linkedInLoginProblem({ ...ok, country: "USA" }) ?? "", /two letters/);
  assert.match(linkedInLoginProblem({ ...ok, proxy: { host: "p.test", port: 1, username: "u", password: "p" } }) ?? "", /not both/);
  assert.match(linkedInLoginProblem({ ...ok, country: undefined, proxy: { host: "p.test", port: 0, username: "u", password: "p" } }) ?? "", /host, port/);
  assert.match(linkedInLoginProblem({ ...ok, inboxMode: "FULL" }) ?? "", /inbox/);
  assert.equal(linkedInLoginProblem({ ...ok, inboxMode: "AllTime" }), null);
  assert.match(linkedInLoginProblem({ how: "cookies", liAt: "short", jsessionId: "x", country: "US" }) ?? "", /li_at/);
  assert.equal(linkedInLoginProblem({ how: "cookies", liAt: "A".repeat(40), jsessionId: "ajax:123", country: "GB" }), null);
});

test("The LinkedIn login is a card only: the AI never gets a tool that takes a password", () => {
  assert.ok(HEYREACH_CARD_TOOLS.has("heyreach_linkedin_login"));
  const login = heyreachTools.find((t) => t.name === "heyreach_linkedin_login");
  assert.ok(login);
  assert.deepEqual(Object.keys(login.input_schema.properties).sort(), ["account_id", "mode", "reason"], "no password, cookie, PIN or proxy fields");
  for (const t of heyreachTools) {
    const fields = JSON.stringify(t.input_schema.properties);
    assert.doesNotMatch(fields, /"(password|li_at|jsessionid|pin|cookies?)"\s*:/i, `${t.name} takes no LinkedIn secret`);
  }
  assert.match(HEYREACH_RULES, /NEVER ask for a LinkedIn password, cookie, code/);
});

test("Every HeyReach tool Baba is given exists on the server, and every change waits for approval", () => {
  const names = heyreachTools.map((t) => t.name);
  for (const n of names) assert.ok(HEYREACH_TOOL_NAMES.has(n) || HEYREACH_CARD_TOOLS.has(n), n);
  for (const n of HEYREACH_TOOL_NAMES) assert.ok(names.includes(n), `${n} is described to the AI`);
  assert.ok(HEYREACH_NEEDS_APPROVAL.has("heyreach_voice"));
  assert.equal(trustOffer("heyreach_voice", { action: "clone_voice" }), null, "voice changes are never trusted actions");
  const custom = readFileSync(new URL("../../src/lib/baba/custom-tools.ts", import.meta.url), "utf8");
  assert.match(custom, /event\.name === "heyreach_linkedin_login"/);
});

test("Voice changes: consent is required, inputs are checked, and the card says what happens", () => {
  assert.match(heyreachPrecheck("heyreach_voice", { action: "clone_voice", file_name: "me.m4a" }) ?? "", /consent/);
  assert.match(heyreachPrecheck("heyreach_voice", { action: "clone_voice", file_name: "me.exe", consent_confirmed: true }) ?? "", /audio file/);
  assert.equal(heyreachPrecheck("heyreach_voice", { action: "clone_voice", file_name: "me.m4a", consent_confirmed: true }), null);
  assert.match(heyreachPrecheck("heyreach_voice", { action: "set_sender_voice", account_id: 11, custom_voice_id: 5, predefined_voice_id: 2 }) ?? "", /exactly one/);
  assert.equal(heyreachPrecheck("heyreach_voice", { action: "set_sender_voice", account_id: 11, elevenlabs_voice_id: "21m00Tcm4TlvDq8ikWAM" }), null);
  assert.match(heyreachPrecheck("heyreach_voice", { action: "set_sender_voices", assignments: [{ account_id: 11 }] }) ?? "", /Assignment 1/);
  assert.match(heyreachPrecheck("heyreach_voice", { action: "sing" }) ?? "", /action must be one of/);
  assert.match(heyreachApprovalSummary("heyreach_voice", { action: "clone_voice", file_name: "me.m4a", consent_confirmed: true }), /You confirm the person whose voice it is agreed/);
  assert.match(heyreachApprovalSummary("heyreach_voice", { action: "set_sender_voice", account_id: 11, custom_voice_id: 5 }), /11/);
  assert.ok(heyreachLabel("heyreach_voice", { action: "upload_clip" }));
  assert.equal(audioType("a.M4A"), "audio/mp4");
  assert.equal(audioType("a.bin", "audio/ogg"), "audio/ogg");
  assert.equal(audioType("a.exe"), null);
});

test("Sender inbox modes and member permissions use HeyReach's documented values", () => {
  assert.equal(heyreachPrecheck("heyreach_senders", { action: "set_inbox_sync", account_id: 11, mode: "all time" }), null);
  assert.equal(heyreachPrecheck("heyreach_senders", { action: "set_inbox_sync", account_id: 11, mode: "HeyReachOnly" }), null);
  assert.match(heyreachPrecheck("heyreach_senders", { action: "set_inbox_sync", account_id: 11, mode: "FULL" }) ?? "", /AllTime|HeyReachOnly/);
  assert.deepEqual(permissionsFrom({ viewCampaigns: true, manageEverything: true }), { viewCampaigns: true });
  assert.match(heyreachPrecheck("heyreach_org_manage", { action: "invite_members", inviter_email: "me@b.test", emails: ["a@b.test"], workspace_ids: [3], permissions: { manageEverything: true } }) ?? "", /manageEverything/);
});

test("Workspace API keys never reach the AI, whatever shape HeyReach answers in", () => {
  const hidden = hideApiKeys({ apiKeys: { publicApi: "hr_live_ABCDEFGH12345678", n8N: null, make: { key: "x" }, zapier: "", mcp: "mcpkey_ZZZZZZZZZZZZ9876" } }) as { apiKeys: Record<string, unknown> };
  assert.deepEqual(hidden.apiKeys, { publicApi: "••••5678", n8N: null, make: "[hidden]", zapier: "[hidden]", mcp: "••••9876" });
  assert.doesNotMatch(JSON.stringify(hidden), /ABCDEFGH|ZZZZZZ/);
});

test("Sequence rules from HeyReach's docs: which steps branch, reply exits, voice versions", () => {
  const msgReplyExit = describeSequence({
    nodeType: "MESSAGE",
    payload: { messages: ["Hi there"] },
    conditionalNode: { nodeType: "END" },
    unconditionalNode: { nodeType: "END", actionDelay: 2, actionDelayUnit: "DAY" },
  });
  assert.deepEqual(msgReplyExit.problems, []);
  assert.equal(msgReplyExit.v2, true, "a reply exit only works through the V2 endpoints");

  const badExit = describeSequence({ nodeType: "MESSAGE", payload: { messages: ["Hi"] }, conditionalNode: { nodeType: "LIKE_POST" }, unconditionalNode: { nodeType: "END" } });
  assert.match(badExit.problems.join("\n"), /must be an END step/);
  const likeBranch = describeSequence({ nodeType: "LIKE_POST", conditionalNode: { nodeType: "END" }, unconditionalNode: { nodeType: "END" } });
  assert.match(likeBranch.problems.join("\n"), /only CONNECTION_REQUEST, CHECK_IS_CONNECTION, CHECK_IS_OPEN_PROFILE and FIND_EMAIL/);
  const findEmail = describeSequence({ nodeType: "FIND_EMAIL", conditionalNode: { nodeType: "SEND_LEAD_TO_BISON", unconditionalNode: { nodeType: "END" } }, unconditionalNode: { nodeType: "END" } });
  assert.deepEqual(findEmail.problems, []);
  assert.match(findEmail.lines.join("\n"), /if an email is found → Send the lead to EmailBison/);
  assert.match(describeSequence({ nodeType: "END", actionDelay: 101 }).problems[0], /0 to 100/);
  assert.equal(describeSequence({ nodeType: "END", actionDelay: 1 }).lines[0], "after 1 hour: End", "HOUR is the default unit");

  const voice = describeSequence({
    nodeType: "MESSAGE",
    payload: {
      messageVersions: [
        { type: "TEXT", message: "Hello" },
        { type: "VOICE", voiceMode: "DYNAMIC", message: "Hi, quick hello" },
        { type: "VOICE", voiceMode: "DYNAMIC", message: "Too short" },
        { type: "VOICE", voiceMode: "STATIC", staticClipId: 77 },
        { type: "VOICE", voiceMode: "STATIC", message: "text" },
      ],
    },
    unconditionalNode: { nodeType: "END" },
  });
  assert.equal(voice.v2, true);
  assert.equal(voice.problems.length, 3, voice.problems.join("\n"));
  assert.match(voice.problems.join("\n"), /at least 3 words/);
  assert.match(voice.problems.join("\n"), /needs staticClipId/);
  assert.match(voice.problems.join("\n"), /no message text/);

  assert.deepEqual(sequenceV2({ nodeType: "CONNECTION_REQUEST", payload: { messages: [""] }, conditionalNode: { nodeType: "MESSAGE", payload: { messages: ["A", "B"], fallbackMessage: "F" } } }), {
    nodeType: "CONNECTION_REQUEST",
    payload: { messages: [""] },
    conditionalNode: { nodeType: "MESSAGE", payload: { fallbackMessage: "F", messageVersions: [{ type: "TEXT", message: "A" }, { type: "TEXT", message: "B" }] } },
  });
});

test("Blacklist flags only on new campaigns built from steps; seat limits can't be removed", () => {
  assert.match(heyreachPrecheck("heyreach_campaign_build", { campaign_id: 7, exclude_lead_blacklist: false }) ?? "", /new campaign/);
  assert.match(heyreachPrecheck("heyreach_campaign_build", { name: "C", list_id: 4, account_ids: [11], template_campaign_id: 7, exclude_company_blacklist: true }) ?? "", /new campaign/);
  assert.match(heyreachPrecheck("heyreach_org_manage", { action: "update_workspace", workspace_id: 3, seats_limit: 0 }) ?? "", /at least 1|can't remove/);
});

test("Blacklist entries that can't be used are named, not quietly dropped", () => {
  assert.match(heyreachPrecheck("heyreach_manage", { action: "blacklist_companies", companies: [{ url: "https://www.linkedin.com/company/acme" }, { url: "https://www.linkedin.com/school/uni", name: "Uni" }] }) ?? "", /^Company 2: .*school/);
  assert.equal(heyreachPrecheck("heyreach_manage", { action: "blacklist_companies", companies: [{ url: "https://www.linkedin.com/showcase/labs" }, { name: "Globex" }] }), null);
  assert.match(heyreachPrecheck("heyreach_manage", { action: "blacklist_people", people: [{ email: "jo@x.test" }, { email: "not-an-email" }] }) ?? "", /^Person 2 /);
  assert.equal(heyreachPrecheck("heyreach_manage", { action: "blacklist_people", people: [{ linkedin_id: "ACo1" }] }), null);
});
