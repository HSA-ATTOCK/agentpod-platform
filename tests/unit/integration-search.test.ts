import assert from "node:assert/strict";
import { test } from "node:test";
import { integrationCatalog } from "../../src/config/integrations";
import { matchScore, normalise, pageEntries, searchEntries, type SearchEntry } from "../../src/lib/integrations/search";

const all: SearchEntry[] = [...integrationCatalog.map(({ id, name, category, keywords }) => ({ id, name, category, keywords })), ...pageEntries];
const find = (query: string, category?: Parameters<typeof searchEntries>[2]) => searchEntries(all, query, category);

test("every card on the page has one entry (no duplicate Slack, HubSpot, Outlook or Shopify)", () => {
  const ids = all.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  const names = all.map((e) => normalise(e.name));
  for (const name of ["slack", "hubspot", "shopify"]) assert.equal(names.filter((n) => n === name).length, 1, name);
  assert.ok(!ids.includes("outlook"), "Outlook is the Microsoft 365 card");
});

test("hosting words find Vercel, Hostinger and Cloudflare", () => {
  for (const query of ["host", "hosting", "Hosting", "vercel", "domain", "dns", "deploy", "website"]) {
    const found = find(query);
    assert.ok(found.includes("vercel") || found.includes("hostinger"), `${query} → ${found.join(",")}`);
  }
  assert.deepEqual(find("vercel").slice(0, 1), ["vercel"]);
  assert.deepEqual(find("hostinger").slice(0, 1), ["hostinger"]);
  assert.deepEqual(find("cloudflare").slice(0, 1), ["cloudflare"]);
  assert.deepEqual(new Set(find("host")), new Set(["vercel", "hostinger", "cloudflare"]));
});

test("Slack finds exactly one card", () => {
  assert.deepEqual(find("slack"), ["slack"]);
});

test("searching by what you want done", () => {
  assert.ok(find("invoices").includes("quickbooks"));
  assert.ok(find("invoices").includes("xero"));
  assert.ok(find("outlook").includes("microsoft"));
  assert.ok(find("email").includes("gmail"));
  assert.ok(find("email").includes("microsoft"));
  assert.ok(find("store").includes("shopify"));
});

test("small typos still match, short nonsense doesn't", () => {
  assert.equal(find("vercell")[0], "vercel");
  assert.equal(find("hubspt")[0], "hubspot");
  assert.equal(find("quikbooks")[0], "quickbooks");
  assert.deepEqual(find("zzz"), []);
  assert.deepEqual(find("airtable"), []);
});

test("names rank above keywords, and every word must match", () => {
  assert.ok(matchScore({ name: "Vercel", keywords: [] }, "vercel") > matchScore({ name: "Other", keywords: ["vercel"] }, "vercel"));
  assert.deepEqual(find("google calendar"), ["gcal"]);
});

test("category filter narrows the results", () => {
  assert.deepEqual(new Set(find("", "hosting")), new Set(["vercel", "hostinger", "cloudflare"]));
  assert.deepEqual(find("slack", "finance"), []);
});
