import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTOMATION_STARTERS, automationIdeas } from "../../src/lib/integrations/n8n-ideas";
import { startersFor } from "../../src/components/ask/starters";

test("ideas only use tools the workspace has connected", () => {
  assert.deepEqual(automationIdeas([]), []);
  assert.deepEqual(automationIdeas(["n8n"]), []);
  const shop = automationIdeas(["n8n", "shopify"]);
  assert.ok(shop.length >= 1);
  for (const idea of shop) assert.ok(idea.tools.every((t) => ["shopify"].includes(t)), idea.title);
  const titles = (c: string[]) => automationIdeas(c).map((i) => i.title);
  assert.ok(titles(["hubspot"]).some((t) => /lead/i.test(t)));
  assert.ok(titles(["quickbooks"]).some((t) => /invoice/i.test(t)));
  assert.deepEqual(titles(["xero"]), titles(["quickbooks"]));
  assert.ok(titles(["heyreach"]).some((t) => /linkedin/i.test(t)));
  assert.ok(titles(["database"]).length >= 1);
  assert.ok(titles(["google"]).length >= 1);
  // No duplicates even when both accounting tools are connected
  const both = titles(["quickbooks", "xero"]);
  assert.equal(new Set(both).size, both.length);
  // One accounting tool per idea, and ideas that don't alert don't claim Slack
  assert.deepEqual(automationIdeas(["quickbooks", "xero"])[0].tools, ["quickbooks"]);
  const save = automationIdeas(["google", "slack"]).find((i) => /attachments/i.test(i.title))!;
  assert.deepEqual(save.tools, ["google"]);
});

test("ideas send alerts to Slack, else email, else 'me by email'", () => {
  const order = (c: string[]) => automationIdeas(["shopify", ...c]).find((i) => /order/i.test(i.title))!;
  assert.match(order(["slack"]).prompt, /Slack channel/);
  assert.deepEqual(order(["slack"]).tools.sort(), ["shopify", "slack"]);
  assert.match(order(["google"]).prompt, /my Gmail/);
  assert.deepEqual(order(["google"]).tools.sort(), ["google", "shopify"]);
  assert.match(order(["microsoft"]).prompt, /my Outlook/);
  assert.match(order([]).prompt, /email me/);
  assert.deepEqual(order([]).tools, ["shopify"]);
});

test("every idea and starter asks Baba to plan first, uses n8n and never sends a secret", () => {
  const all = [...AUTOMATION_STARTERS, ...automationIdeas(["google", "slack", "shopify", "hubspot", "quickbooks", "heyreach", "database", "whatsapp"])];
  assert.ok(AUTOMATION_STARTERS.length >= 5);
  for (const idea of all) {
    assert.match(idea.prompt, /n8n/, idea.title);
    assert.match(idea.prompt, /Plan it first/, idea.title);
    assert.ok(idea.title.length <= 32, idea.title);
    assert.doesNotMatch(idea.prompt, /password|api key|token/i, idea.title);
  }
  // Starters need no tool beyond n8n itself
  for (const s of AUTOMATION_STARTERS) assert.deepEqual(s.tools, [], s.title);
  assert.equal(new Set(AUTOMATION_STARTERS.map((s) => s.title)).size, AUTOMATION_STARTERS.length);
});

test("new chat shows automation ideas only when n8n is connected", () => {
  const titles = (c: string[]) => startersFor(c, false).map((s) => s.title);
  assert.ok(!startersFor(["shopify"], false).some((s) => s.icon === "zap"));
  const withN8n = startersFor(["n8n", "shopify"], false);
  assert.equal(withN8n.length, 6);
  const auto = withN8n.filter((s) => s.icon === "zap");
  assert.equal(auto.length, 2);
  assert.ok(auto.some((s) => s.prompt === automationIdeas(["shopify"])[0].prompt));
  // Only n8n: ready-made starters fill the automation spots
  const onlyN8n = startersFor(["n8n"], false).filter((s) => s.icon === "zap");
  assert.deepEqual(onlyN8n.map((s) => s.title), AUTOMATION_STARTERS.slice(0, 2).map((s) => s.title));
  // Many connected tools still leave room for automations
  const many = startersFor(["n8n", "google", "quickbooks", "shopify", "hubspot", "slack", "database"], true);
  assert.equal(many.filter((s) => s.icon === "zap").length, 2);
  assert.equal(many.length, 6);
  assert.equal(new Set(titles(["n8n", "google", "slack"])).size, 6);
});
