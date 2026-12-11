import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

// Social media posting on the server (src/lib/integrations/social.ts) against the stand-in
// database: posting now, scheduling, the queue that posts at the right time (once), cancelling,
// failures that tell the person, and one workspace never touching another's posts.
// Facebook, Instagram and LinkedIn are fakes; nothing real is contacted.

const SERVER = fileURLToPath(new URL("../fixtures/mock-supabase/server.cjs", import.meta.url));
const port = 58000 + Math.floor(Math.random() * 1500);
const rest = `http://127.0.0.1:${port}/rest/v1`;
let mock: ChildProcess;

type Social = typeof import("../../src/lib/integrations/social");
let social: Social;

const WS = randomUUID();
const OTHER_WS = randomUUID();
const EMPTY_WS = randomUUID();
const NO_PAGES_WS = randomUUID();
const USER = randomUUID();
const NOW = new Date("2026-12-11T10:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

type Call = { method: string; url: string; auth: string | null; body: string };
let calls: Call[] = [];
let linkedInDown = false;

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  const headers = new Headers(init?.headers);
  calls.push({ method: init?.method ?? "GET", url, auth: headers.get("Authorization"), body: typeof init?.body === "string" ? init.body : "" });
  const { pathname, search } = new URL(url);
  if (url.startsWith("https://graph.facebook.com/")) {
    if (pathname.endsWith("/111/feed")) return reply({ id: "111_222" });
    if (pathname.endsWith("/999/media")) return reply({ id: "c1" });
    if (pathname.endsWith("/c1") && search.includes("status_code")) return reply({ status_code: "FINISHED" });
    if (pathname.endsWith("/999/media_publish")) return reply({ id: "m1" });
    if (pathname.endsWith("/m1") && search.includes("permalink")) return reply({ permalink: "https://www.instagram.com/p/abc/" });
  }
  if (url.startsWith("https://api.linkedin.com/")) {
    if (linkedInDown) return reply({ message: "Expired token" }, 401);
    if (pathname === "/rest/organizationAcls") return reply({ elements: [{ organization: "urn:li:organization:42" }] });
    if (pathname === "/rest/organizations/42") return reply({ localizedName: "Acme Ltd" });
    if (pathname === "/rest/posts") return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:7" } });
  }
  return reply({ error: { message: `unexpected ${url}` } }, 500);
};
const deps = { fetch: fakeFetch, sleep: async () => {}, download: async () => ({ type: "image/jpeg", body: new Uint8Array([1, 2, 3]) }) };
const scope = (workspaceId = WS, now = NOW) => ({ workspaceId, userId: USER, now, deps });

async function insert(table: string, row: Record<string, unknown>) {
  const response = await fetch(`${rest}/${table}`, { method: "POST", headers: { "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify([row]) });
  assert.ok(response.ok, `saving to ${table} answered ${response.status}`);
  return ((await response.json()) as { id: string }[])[0];
}
async function rows<T = Record<string, unknown>>(table: string, query: string) {
  return (await (await fetch(`${rest}/${table}?${query}`)).json()) as T[];
}
type PostRow = { id: string; network: string; account: string; status: string; result: string | null; publish_at: string; payload: { text: string; photoUrl?: string } };
const posts = (workspaceId = WS) => rows<PostRow>("social_posts", `workspace_id=eq.${workspaceId}&order=created_at.asc`);

async function connect(workspaceId: string, provider: string, label: string, config: Record<string, string>, token: string) {
  const { encrypt } = await import("../../src/lib/integrations/crypto");
  const row = await insert("integrations", { workspace_id: workspaceId, provider, label, status: "connected", is_default: true, config, scopes: [] });
  await insert("integration_credentials", {
    integration_id: row.id,
    workspace_id: workspaceId,
    secret_enc: encrypt(token),
    access_token_enc: encrypt(token),
    access_token_expires_at: provider === "linkedin" ? at(60 * 24 * 30).toISOString() : null,
  });
}

before(async () => {
  mock = spawn(process.execPath, [SERVER], {
    env: { NODE_ENV: "test", PATH: process.env.PATH, MOCK_PORT: String(port), STORE: "1", MOCK_EXACT_FILTERS: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the stand-in didn't start")), 10_000);
    mock.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes(`on ${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    mock.on("exit", (code) => reject(new Error(`the stand-in stopped (${code})`)));
  });
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${port}`;
  process.env.SUPABASE_SECRET_KEY = "social-queue-test-key-0123456789";
  delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
  social = await import("../../src/lib/integrations/social");
  await connect(WS, "meta", "My Bakery", { pageId: "111", igUserId: "999", igUsername: "bakery" }, "page-token-111");
  await connect(WS, "linkedin", "Jane Doe", { personUrn: "urn:li:person:abc", companyPages: "true" }, "li-token");
  await connect(OTHER_WS, "meta", "Other Shop", { pageId: "333" }, "page-token-333");
  await connect(NO_PAGES_WS, "linkedin", "Sam Lee", { personUrn: "urn:li:person:sam" }, "li-token-sam");
});
after(() => {
  mock?.kill();
});

test("lists the connected Pages, Instagram accounts and LinkedIn company pages", async () => {
  calls = [];
  const result = await social.runSocialTool("social_accounts", {}, scope());
  assert.equal(result.isError, false, result.text);
  assert.match(result.text, /- My Bakery \(default\)/);
  assert.match(result.text, /- @bakery \(linked to My Bakery\)/);
  assert.match(result.text, /- Jane Doe \(default\); company pages \(use company\): Acme Ltd/);
  // Keys never appear in what Claude sees
  assert.doesNotMatch(result.text, /page-token|li-token/);
});

test("posting now sends it with the Page's own key and keeps a record", async () => {
  calls = [];
  const result = await social.runSocialTool("social_post", { network: "facebook", text: "Open late on Friday!" }, scope());
  assert.equal(result.isError, false, result.text);
  assert.equal(result.text, "Posted on Facebook (My Bakery): https://www.facebook.com/111_222");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/111\/feed$/);
  assert.equal(calls[0].auth, "Bearer page-token-111");
  const saved = (await posts()).find((r) => r.network === "facebook");
  assert.equal(saved?.status, "published");
  assert.equal(saved?.result, "https://www.facebook.com/111_222");
  assert.equal(saved?.account, "My Bakery");
});

test("a scheduled post waits, then the queue posts it once at its time", async () => {
  calls = [];
  const result = await social.runSocialTool(
    "social_post",
    { network: "instagram", account: "@Bakery", text: "Mince pies are back", photo_url: "https://bakery.test/pies.jpg", publish_at: "2026-12-11T12:00:00+01:00" },
    scope(),
  );
  assert.equal(result.isError, false, result.text);
  assert.match(result.text, /^Scheduled on Instagram \(@bakery\) for 2026-12-11 12:00 \(UTC\+01:00\)\. .*Post id [0-9a-f-]{36}/);
  assert.equal(calls.length, 0, "nothing is sent before its time");
  const row = (await posts()).find((r) => r.network === "instagram");
  assert.equal(row?.status, "scheduled");
  assert.equal(row?.publish_at, "2026-12-11T11:00:00.000Z");
  assert.equal(row?.payload.photoUrl, "https://bakery.test/pies.jpg");

  const listed = await social.runSocialTool("social_scheduled_posts", {}, scope());
  assert.match(listed.text, new RegExp(`\\[${row!.id}\\] 2026-12-11 11:00 UTC · Instagram · @bakery: "Mince pies are back"`));
  assert.match(listed.text, /Recently posted or failed:\n- \[[0-9a-f-]+\] .* Facebook · My Bakery: "Open late on Friday!" → https:\/\/www\.facebook\.com\/111_222/);

  // Not yet
  assert.deepEqual(await social.runDueSocialPosts({ now: at(30), deps }), { posted: 0, failed: 0 });
  assert.equal(calls.length, 0);
  // Its time
  const run = await social.runDueSocialPosts({ now: at(61), deps });
  assert.equal(run.posted, 1);
  assert.deepEqual(
    calls.map((c) => `${c.method} ${new URL(c.url).pathname}`),
    ["POST /v24.0/999/media", "GET /v24.0/c1", "POST /v24.0/999/media_publish", "GET /v24.0/m1"],
  );
  assert.ok(calls.every((c) => c.auth === "Bearer page-token-111"));
  const done = (await posts()).find((r) => r.id === row!.id);
  assert.equal(done?.status, "published");
  assert.equal(done?.result, "https://www.instagram.com/p/abc/");
  // Never twice
  calls = [];
  assert.deepEqual(await social.runDueSocialPosts({ now: at(70), deps }), { posted: 0, failed: 0 });
  assert.equal(calls.length, 0);
});

test("a cancelled post is never sent, and only its own workspace can cancel it", async () => {
  const result = await social.runSocialTool("social_post", { network: "facebook", text: "Boxing Day sale", publish_at: "2026-12-26T09:00:00Z" }, scope());
  assert.equal(result.isError, false, result.text);
  const id = /Post id ([0-9a-f-]{36})/.exec(result.text)![1];

  const stranger = await social.runSocialTool("social_cancel_post", { post_id: id }, scope(OTHER_WS));
  assert.equal(stranger.isError, true);
  assert.equal((await posts()).find((r) => r.id === id)?.status, "scheduled");

  const cancelled = await social.runSocialTool("social_cancel_post", { post_id: id }, scope());
  assert.equal(cancelled.isError, false, cancelled.text);
  assert.equal((await posts()).find((r) => r.id === id)?.status, "cancelled");
  const again = await social.runSocialTool("social_cancel_post", { post_id: id }, scope());
  assert.equal(again.isError, true);
  assert.match(again.text, /isn't waiting any more/);

  calls = [];
  await social.runDueSocialPosts({ now: new Date("2026-12-26T09:05:00Z"), deps });
  assert.equal(calls.length, 0);
  assert.equal((await posts()).find((r) => r.id === id)?.status, "cancelled");
});

test("a scheduled post that fails is marked failed and the person who scheduled it is told", async () => {
  const result = await social.runSocialTool("social_post", { network: "linkedin", text: "We're hiring", publish_at: "2026-12-12T08:00:00Z" }, scope());
  assert.equal(result.isError, false, result.text);
  const id = /Post id ([0-9a-f-]{36})/.exec(result.text)![1];
  linkedInDown = true;
  try {
    const run = await social.runDueSocialPosts({ now: new Date("2026-12-12T08:01:00Z"), deps });
    assert.equal(run.failed, 1);
  } finally {
    linkedInDown = false;
  }
  const row = (await posts()).find((r) => r.id === id);
  assert.equal(row?.status, "failed");
  assert.match(row?.result ?? "", /Reconnect LinkedIn in Integrations/);
  const notes = await rows<{ kind: string; title: string; body: string; workspace_id: string }>("notifications", `user_id=eq.${USER}`);
  const note = notes.find((n) => n.title === "A scheduled LinkedIn post didn't go out");
  assert.ok(note, JSON.stringify(notes));
  assert.equal(note.kind, "danger");
  assert.equal(note.workspace_id, WS);
  assert.match(note.body, /^Jane Doe: LinkedIn didn't accept the sign-in/);
});

test("a post interrupted while sending is marked failed, never sent again", async () => {
  const stuck = await insert("social_posts", {
    workspace_id: WS,
    network: "facebook",
    account: "My Bakery",
    payload: { text: "Half sent" },
    publish_at: at(-30).toISOString(),
    status: "publishing",
    created_by: USER,
    updated_at: at(-20).toISOString(),
  });
  calls = [];
  await social.runDueSocialPosts({ now: NOW, deps });
  assert.equal(calls.length, 0);
  const row = (await posts()).find((r) => r.id === stuck.id);
  assert.equal(row?.status, "failed");
  assert.match(row?.result ?? "", /interrupted/);
});

test("a time that passed while waiting for approval posts straight away; a long-gone one is refused", async () => {
  calls = [];
  const late = await social.runSocialTool("social_post", { network: "linkedin", company: "acme ltd", text: "Hello from Acme", publish_at: "2026-12-11T09:55:00Z" }, scope());
  assert.equal(late.isError, false, late.text);
  assert.equal(late.text, "Posted on LinkedIn (Jane Doe): https://www.linkedin.com/feed/update/urn:li:share:7/");
  const sent = calls.find((c) => c.url.endsWith("/rest/posts"));
  assert.equal(JSON.parse(sent!.body).author, "urn:li:organization:42");

  calls = [];
  const gone = await social.runSocialTool("social_post", { network: "facebook", text: "Too late", publish_at: "2026-12-11T09:00:00Z" }, scope());
  assert.equal(gone.isError, true);
  assert.match(gone.text, /has passed/);
  assert.equal(calls.length, 0);
});

test("unknown accounts, missing connections and missing company access are explained, and nothing is sent", async () => {
  calls = [];
  const wrong = await social.runSocialTool("social_post", { network: "facebook", account: "Other Shop", text: "Hi" }, scope());
  assert.equal(wrong.isError, true);
  assert.equal(wrong.text, '"Other Shop" isn\'t a connected Facebook Page. Connected: My Bakery.');

  const none = await social.runSocialTool("social_post", { network: "facebook", text: "Hi" }, scope(EMPTY_WS));
  assert.equal(none.isError, true);
  assert.match(none.text, /request_connection with service "meta"/);
  const noLinkedIn = await social.runSocialTool("social_post", { network: "linkedin", text: "Hi" }, scope(EMPTY_WS));
  assert.match(noLinkedIn.text, /request_connection with service "linkedin"/);

  const noInstagram = await social.runSocialTool("social_post", { network: "instagram", text: "Hi", photo_url: "https://shop.test/a.jpg" }, scope(OTHER_WS));
  assert.match(noInstagram.text, /None of the connected Facebook Pages has an Instagram account linked/);

  const noCompany = await social.runSocialTool("social_post", { network: "linkedin", company: "Acme Ltd", text: "Hi" }, scope(NO_PAGES_WS));
  assert.match(noCompany.text, /access \["pages"\]/);

  const accounts = await social.runSocialTool("social_accounts", {}, scope(EMPTY_WS));
  assert.match(accounts.text, /Facebook and Instagram: not connected \(request_connection with service "meta"\)\./);
  assert.match(accounts.text, /LinkedIn: not connected \(request_connection with service "linkedin"\)\./);

  assert.equal(calls.length, 0);
  assert.equal((await posts(EMPTY_WS)).length, 0);
});

test("nothing is posted while maintenance mode is on", async () => {
  await fetch(`${rest}/platform_settings?id=eq.1`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ maintenance_mode: true }) });
  try {
    await social.runSocialTool("social_post", { network: "facebook", text: "During maintenance", publish_at: "2026-12-13T08:00:00Z" }, scope());
    calls = [];
    assert.deepEqual(await social.runDueSocialPosts({ now: new Date("2026-12-13T08:01:00Z"), deps }), { posted: 0, failed: 0 });
    assert.equal(calls.length, 0);
  } finally {
    await fetch(`${rest}/platform_settings?id=eq.1`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ maintenance_mode: false }) });
  }
  const run = await social.runDueSocialPosts({ now: new Date("2026-12-13T08:01:00Z"), deps });
  assert.equal(run.posted, 1);
});

test("viewers can read but can't post or cancel", async () => {
  calls = [];
  const viewer = { ...scope(), role: "viewer" };
  const post = await social.runSocialTool("social_post", { network: "facebook", text: "Hello" }, viewer);
  assert.equal(post.isError, true);
  assert.match(post.text, /Viewers/);
  const cancel = await social.runSocialTool("social_cancel_post", { post_id: randomUUID() }, viewer);
  assert.equal(cancel.isError, true);
  assert.match(cancel.text, /Viewers/);
  assert.equal(calls.length, 0, "nothing sent");
  const read = await social.runSocialTool("social_scheduled_posts", {}, viewer);
  assert.equal(read.isError, false, read.text);
});
