import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { connectionName, isShareable, mayUse, parseShareInput } from "../../src/lib/integrations/sharing-core";

// Sharing a connection with another workspace by its owner's email: what can be shared, what the form
// accepts, and what a read-only share allows.

test("real connections can be shared; setup apps, WhatsApp and links shared with you can't", () => {
  for (const p of ["google", "slack", "hubspot", "microsoft", "quickbooks", "xero", "shopify", "meta", "linkedin", "vercel", "cloudflare", "hostinger", "heyreach", "heyreach_org", "api_key", "database"]) {
    assert.equal(isShareable({ provider: p, shared_from: null }), true, p);
  }
  for (const p of ["google_app", "slack_app", "whatsapp", "something_new"]) assert.equal(isShareable({ provider: p, shared_from: null }), false, p);
  assert.equal(isShareable({ provider: "google", shared_from: "x" }), false, "no sharing on of a connection shared with you");
});

test("the share form: one connection, a real email (kept lower-case), read only or read and change", () => {
  const id = "6f1f2c1e-1111-4111-8111-111111111111";
  assert.deepEqual(parseShareInput({ integrationId: id, email: "  Bob@Example.COM ", access: "write" }), { integrationId: id, email: "bob@example.com", access: "write" });
  assert.deepEqual(parseShareInput({ integrationId: id, email: "bob@example.com" }), { integrationId: id, email: "bob@example.com", access: "read" }, "read only unless asked");
  for (const bad of [
    { integrationId: "nope", email: "bob@example.com" },
    { integrationId: id, email: "bob" },
    { integrationId: id, email: "bob@example.com", access: "admin" },
    { integrationId: id, email: `${"x".repeat(320)}@example.com` },
    null,
  ]) {
    assert.equal(typeof parseShareInput(bad), "string", JSON.stringify(bad));
  }
});

test("a read-only share can read but never change anything; read and change can do both", () => {
  assert.equal(mayUse("read", "read"), true);
  assert.equal(mayUse("read", "write"), false);
  assert.equal(mayUse("write", "write"), true);
  assert.equal(mayUse("write", "read"), true);
});

test("connections are named so people know which one they're sharing", () => {
  assert.equal(connectionName({ provider: "google", label: "a@gmail.com", account_email: "a@gmail.com" }), "Google (a@gmail.com)");
  assert.equal(connectionName({ provider: "hubspot", label: "Acme", account_email: null }), "HubSpot (Acme)");
  assert.equal(connectionName({ provider: "vercel", label: "", account_email: null }), "Vercel");
  assert.equal(connectionName({ provider: "api_key", label: "Stripe", account_email: null }), "Stripe (API key)");
  assert.equal(connectionName({ provider: "database", label: "Orders DB", account_email: null }), "Orders DB (database)");
});

test("every connection that can be shared reads its login through the sharing check, and Baba's tools say how they use it", () => {
  const read = (f: string) => readFileSync(`${__dirname}/../../src/lib/${f}`, "utf8");
  for (const f of ["cloudflare", "hostinger", "vercel", "heyreach", "connections", "databases", "oauth-apps", "google/oauth"]) {
    assert.match(read(`integrations/${f}.ts`), /await credentialSource\(/, f);
  }
  // A refreshed token is saved on the original, refreshed with the original workspace's app
  assert.match(read("integrations/oauth-apps.ts"), /oauthClientFor\(source\.workspaceId, p\)/);
  assert.match(read("integrations/google/oauth.ts"), /googleClientFor\(source\.workspaceId, account\.client\)/);
  assert.doesNotMatch(read("integrations/oauth-apps.ts"), /\.eq\("integration_id", chosen\.id\)/);
  assert.doesNotMatch(read("integrations/google/oauth.ts"), /\.eq\("integration_id", account\.id\)\s*\n?\s*\.maybeSingle\(\);\s*\n\s*if \(!data\) throw/);
  assert.match(read("baba/custom-tools.ts"), /withConnectionUse\(needsApproval\(name, input\) \? "write" : "read", \(\) => runToolInner\(name, input, scope\)\)/);
  assert.match(read("briefing/briefing.ts"), /withConnectionUse\("read"/);
  assert.match(read("custom-agents/custom-agents.ts"), /withConnectionUse\("read"/);
});
