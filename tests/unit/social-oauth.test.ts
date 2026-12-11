import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

// Connecting Facebook (with Instagram) and LinkedIn: the sign-in address asks for the right
// permissions, and finishing the sign-in saves the right accounts (src/lib/integrations/oauth-apps.ts).
// Runs against the stand-in database; Facebook and LinkedIn are fakes.

const SERVER = fileURLToPath(new URL("../fixtures/mock-supabase/server.cjs", import.meta.url));
const port = 59600 + Math.floor(Math.random() * 300);
const rest = `http://127.0.0.1:${port}/rest/v1`;
let mock: ChildProcess;
type OAuth = typeof import("../../src/lib/integrations/oauth-apps");
let oauth: OAuth;
let decrypt: (sealed: string) => string;

const realFetch = globalThis.fetch;
type Call = { method: string; url: string; body: string; auth: string | null };
let calls: Call[] = [];
let pages: unknown[] = [];

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

before(async () => {
  mock = spawn(process.execPath, [SERVER], { env: { NODE_ENV: "test", PATH: process.env.PATH, MOCK_PORT: String(port), STORE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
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
  process.env.SUPABASE_SECRET_KEY = "social-oauth-test-key-0123456789";
  delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
    const body = init?.body instanceof URLSearchParams ? init.body.toString() : typeof init?.body === "string" ? init.body : "";
    calls.push({ method: init?.method ?? "GET", url, body, auth: new Headers(init?.headers).get("Authorization") });
    const form = new URLSearchParams(body);
    if (url === "https://graph.facebook.com/v24.0/oauth/access_token") {
      if (form.get("grant_type") === "fb_exchange_token") return reply({ access_token: `long-${form.get("fb_exchange_token")}`, token_type: "bearer", expires_in: 5_183_944 });
      if (form.get("code") === "good") return reply({ access_token: "short-user", token_type: "bearer", expires_in: 3600 });
      return reply({ error: { message: "Invalid verification code format.", type: "OAuthException", code: 100 } }, 400);
    }
    if (url.startsWith("https://graph.facebook.com/v24.0/me/accounts")) return reply({ data: pages });
    if (url === "https://www.linkedin.com/oauth/v2/accessToken") {
      return reply({ access_token: "li-access", expires_in: 5_184_000, scope: form.get("code") === "pages" ? "openid,profile,w_member_social,w_organization_social,rw_organization_admin" : "openid,profile,w_member_social" });
    }
    if (url === "https://api.linkedin.com/v2/userinfo") return reply({ sub: "abc123", name: "Jane Doe" });
    return reply({ error: `unexpected ${url}` }, 500);
  }) as typeof fetch;
  oauth = await import("../../src/lib/integrations/oauth-apps");
  ({ decrypt } = await import("../../src/lib/integrations/crypto"));
});
after(() => {
  globalThis.fetch = realFetch;
  mock?.kill();
});

type IntegrationRow = { id: string; provider: string; label: string; is_default: boolean; config: Record<string, string>; scopes: string[] };
type CredRow = { integration_id: string; secret_enc: string; access_token_enc: string; access_token_expires_at: string | null };
const integrations = async (ws: string, provider: string) =>
  (await (await realFetch(`${rest}/integrations?workspace_id=eq.${ws}&provider=eq.${provider}&order=created_at.asc`)).json()) as IntegrationRow[];
const credential = async (id: string) => ((await (await realFetch(`${rest}/integration_credentials?integration_id=eq.${id}`)).json()) as CredRow[])[0];

async function workspaceWithApp(provider: "meta" | "linkedin", clientId: string) {
  const ws = randomUUID();
  await oauth.saveOAuthApp({ workspaceId: ws, userId: randomUUID(), provider, clientId, clientSecret: "app-secret-value" });
  return ws;
}

test("the Facebook sign-in asks for Page and Instagram posting permissions", () => {
  const url = new URL(oauth.oauthAuthorizeUrl("https://baba.test", "meta", "STATE", { id: "1234567890123456", secret: "s" }));
  assert.equal(`${url.origin}${url.pathname}`, "https://www.facebook.com/v24.0/dialog/oauth");
  assert.equal(url.searchParams.get("client_id"), "1234567890123456");
  assert.equal(url.searchParams.get("redirect_uri"), "https://baba.test/api/integrations/oauth/meta/callback");
  assert.equal(url.searchParams.get("scope"), "pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management");
  assert.equal(url.searchParams.get("state"), "STATE");
  assert.equal(oauth.PROVIDERS.meta.name, "Facebook and Instagram");
});

test("the LinkedIn sign-in asks for company pages only when asked to", () => {
  const plain = new URL(oauth.oauthAuthorizeUrl("https://baba.test", "linkedin", "S", { id: "86abcdefgh1234", secret: "s" }));
  assert.equal(`${plain.origin}${plain.pathname}`, "https://www.linkedin.com/oauth/v2/authorization");
  assert.equal(plain.searchParams.get("scope"), "openid profile w_member_social");
  const withPages = new URL(oauth.oauthAuthorizeUrl("https://baba.test", "linkedin", "S", { id: "86abcdefgh1234", secret: "s" }, undefined, ["pages", "nonsense"]));
  assert.equal(withPages.searchParams.get("scope"), "openid profile w_member_social w_organization_social rw_organization_admin");
  // Other services ignore it
  const slack = new URL(oauth.oauthAuthorizeUrl("https://baba.test", "slack", "S", { id: "1.2", secret: "s" }, undefined, ["pages"]));
  assert.doesNotMatch(slack.searchParams.get("scope") ?? "", /organization/);
});

test("app IDs are checked before they're saved", async () => {
  await assert.rejects(oauth.saveOAuthApp({ workspaceId: randomUUID(), userId: randomUUID(), provider: "meta", clientId: "my-app", clientSecret: "app-secret-value" }), /doesn't look like a Facebook and Instagram Client ID/);
  await assert.rejects(oauth.saveOAuthApp({ workspaceId: randomUUID(), userId: randomUUID(), provider: "linkedin", clientId: "86 abc", clientSecret: "app-secret-value" }), /LinkedIn Client ID/);
});

test("connecting Facebook saves each Page with its own key; reconnecting updates them", async () => {
  const ws = await workspaceWithApp("meta", "1234567890123456");
  pages = [
    { id: "111", name: "My Bakery", access_token: "page-key-111", instagram_business_account: { id: "999", username: "bakery" } },
    { id: "222", name: "Second Shop", access_token: "page-key-222" },
  ];
  calls = [];
  const label = await oauth.completeOAuthConnection({ provider: "meta", code: "good", origin: "https://baba.test", workspaceId: ws, userId: randomUUID() });
  assert.equal(label, "My Bakery, Second Shop");
  // Code → short sign-in → long sign-in → the Pages (asked with the long one)
  const [first, second, third] = calls;
  assert.equal(new URLSearchParams(first.body).get("code"), "good");
  assert.equal(new URLSearchParams(first.body).get("redirect_uri"), "https://baba.test/api/integrations/oauth/meta/callback");
  assert.equal(new URLSearchParams(second.body).get("fb_exchange_token"), "short-user");
  assert.equal(third.auth, "Bearer long-short-user");

  const rows = await integrations(ws, "meta");
  assert.deepEqual(
    rows.map((r) => [r.label, r.is_default, r.config]),
    [
      ["My Bakery", true, { pageId: "111", igUserId: "999", igUsername: "bakery" }],
      ["Second Shop", false, { pageId: "222" }],
    ],
  );
  const cred = await credential(rows[0].id);
  assert.equal(decrypt(cred.access_token_enc), "page-key-111");
  assert.equal(decrypt(cred.secret_enc), "page-key-111");
  assert.equal(cred.access_token_expires_at, null, "Page keys from a long sign-in don't expire");
  const token = await oauth.oauthAccessToken(ws, "meta", "second shop");
  assert.equal(token?.token, "page-key-222");

  // Reconnect: the Page was renamed and got a new key; no duplicate rows
  pages = [{ id: "111", name: "My Bakery Ltd", access_token: "page-key-111-new", instagram_business_account: { id: "999", username: "bakery" } }];
  await oauth.completeOAuthConnection({ provider: "meta", code: "good", origin: "https://baba.test", workspaceId: ws, userId: randomUUID() });
  const again = await integrations(ws, "meta");
  assert.equal(again.length, 2);
  assert.equal(again[0].label, "My Bakery Ltd");
  assert.equal(again[0].is_default, true);
  assert.equal(decrypt((await credential(again[0].id)).access_token_enc), "page-key-111-new");
});

test("connecting Facebook with no Pages says what to do, and saves nothing", async () => {
  const ws = await workspaceWithApp("meta", "1234567890123456");
  pages = [];
  await assert.rejects(
    oauth.completeOAuthConnection({ provider: "meta", code: "good", origin: "https://baba.test", workspaceId: ws, userId: randomUUID() }),
    /No Facebook Pages came back/,
  );
  assert.equal((await integrations(ws, "meta")).length, 0);
  await assert.rejects(
    oauth.completeOAuthConnection({ provider: "meta", code: "bad", origin: "https://baba.test", workspaceId: ws, userId: randomUUID() }),
    /Invalid verification code format/,
  );
});

test("connecting LinkedIn saves who signed in and whether company pages were allowed", async () => {
  const ws = await workspaceWithApp("linkedin", "86abcdefgh1234");
  calls = [];
  const label = await oauth.completeOAuthConnection({ provider: "linkedin", code: "plain", origin: "https://baba.test", workspaceId: ws, userId: randomUUID() });
  assert.equal(label, "Jane Doe");
  assert.equal(calls[1].auth, "Bearer li-access");
  let [row] = await integrations(ws, "linkedin");
  assert.deepEqual(row.config, { personUrn: "urn:li:person:abc123" });
  assert.deepEqual(row.scopes, ["openid", "profile", "w_member_social"]);
  const cred = await credential(row.id);
  assert.equal(decrypt(cred.access_token_enc), "li-access");
  assert.ok(cred.access_token_expires_at && Date.parse(cred.access_token_expires_at) > Date.now() + 59 * 86_400_000);

  await oauth.completeOAuthConnection({ provider: "linkedin", code: "pages", origin: "https://baba.test", workspaceId: ws, userId: randomUUID() });
  const rows = await integrations(ws, "linkedin");
  assert.equal(rows.length, 1);
  [row] = rows;
  assert.deepEqual(row.config, { personUrn: "urn:li:person:abc123", companyPages: "true" });
});
