import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_MODELS } from "../../src/lib/baba/chat-models";
import { modelName, summarise } from "../../src/lib/baba/cost-breakdown";
import { handoverPreamble, summaryCostCents } from "../../src/lib/baba/fresh-chat";
import { historyText } from "../../src/lib/baba/model-switch";
import { trustExpiry, trustOffer } from "../../src/lib/baba/trusted-actions";
import type { ChatItem } from "../../src/types/chat";

// ---- Where a chat's money went ----

const thread = (over: Record<string, unknown>) => ({
  id: "t",
  parent_thread_id: "primary",
  created_at: "2026-12-08T10:00:00Z",
  status: "idle",
  agent: { type: "agent", name: "Website Builder", model: { id: "claude-sonnet-5-5" } },
  usage: { list_cost: { amount: "0" } },
  ...over,
});

test("model ids read as names", () => {
  assert.equal(modelName("claude-sonnet-5-5"), "Sonnet 5.5");
  assert.equal(modelName("claude-haiku-5-5"), "Haiku 5.5");
  assert.equal(modelName("claude-fable-5-2"), "Fable 5.2");
});

test("a chat's cost is split by agent and sub-task, with the rest as running time", () => {
  const breakdown = summarise({
    totalCents: 5200,
    sessions: [
      {
        threads: [
          thread({ id: "primary", parent_thread_id: null, agent: { type: "agent", name: "Baba", model: { id: "claude-opus-5-5" } }, usage: { list_cost: { amount: "1200" } } }),
          thread({ id: "w1", usage: { list_cost: { amount: "1900" } } }),
          thread({ id: "w2", created_at: "2026-12-08T11:00:00Z", usage: { list_cost: { amount: "1200" } } }),
          thread({ id: "qa", agent: { type: "agent", name: "QA Reviewer", model: { id: "claude-haiku-5-5" } }, usage: { list_cost: { amount: "900" } } }),
        ],
        sent: [
          { to_session_thread_id: "w1", content: [{ type: "text", text: "Build the WMET home page\nwith a hero and contact form" }] },
          { to_session_thread_id: "w1", content: [{ type: "text", text: "A later message" }] },
        ],
      },
    ],
  });
  assert.deepEqual(
    breakdown.agents.map((a) => [a.name, a.cents, a.runs, a.models.join("+"), a.isBaba]),
    [
      ["Website Builder", 3100, 2, "Sonnet 5.5", false],
      ["Baba", 1200, 1, "Opus 5.5", true],
      ["QA Reviewer", 900, 1, "Haiku 5.5", false],
    ],
  );
  assert.equal(breakdown.otherCents, 0);
  assert.equal(breakdown.steps[0].threadId, "w1");
  // What Baba asked for: the first line of its first message to that thread
  assert.equal(breakdown.steps[0].task, "Build the WMET home page with a hero and contact form");
  assert.equal(breakdown.steps.length, 3); // Baba's own thread isn't a sub-task
  assert.equal(breakdown.partial, false);
});

test("running agents and old sessions are flagged, not double-counted", () => {
  const breakdown = summarise({
    totalCents: 1000,
    sessions: [
      { threads: [], sent: [] }, // an old session Claude no longer lists
      { threads: [thread({ id: "p", parent_thread_id: null, status: "running", usage: { list_cost: { amount: "300" } } }), thread({ id: "a", agent: { type: "advisor", model: "claude-opus-5-5" }, usage: null })], sent: [] },
    ],
  });
  assert.equal(breakdown.partial, true);
  assert.equal(breakdown.sessions, 2);
  assert.equal(breakdown.otherCents, 700);
  assert.ok(breakdown.agents.some((a) => a.name === "Advisor" && a.models[0] === "Opus 5.5"));
});

// ---- The model picker's price hints ----

test("price hints follow the list prices (Opus ≈ 2× Sonnet, Haiku cheapest)", () => {
  const byId = Object.fromEntries(CHAT_MODELS.map((m) => [m.id, m]));
  assert.ok(byId["claude-opus-5-5"].price.level > byId["claude-sonnet-5-5"].price.level);
  assert.ok(byId["claude-sonnet-5-5"].price.level > byId["claude-haiku-5-5"].price.level);
  assert.match(byId["claude-opus-5-5"].price.relative, /2× Sonnet/);
});

// ---- Continue in a fresh chat ----

test("the summary's cost uses Haiku's prices, rounded up to a cent", () => {
  assert.equal(summaryCostCents(0, 0), 0);
  assert.equal(summaryCostCents(10_000, 800), 1); // $0.0014
  assert.equal(summaryCostCents(100_000, 20_000), 2); // $0.10 per million in, $0.50 out
  assert.equal(summaryCostCents(200_000, 0), 10); // over 100K tokens: $0.50 per million
});

test("a continued chat starts from the summary and is told where the files are", () => {
  const text = handoverPreamble("WMET website", "Goal: a site", true, "Files you made earlier in this chat are at /mnt/session/uploads/earlier/: a.zip.");
  assert.match(text, /continues an earlier chat \("WMET website"\)/);
  assert.match(text, /<earlier_chat>\nGoal: a site\n<\/earlier_chat>/);
  assert.match(text, /\/mnt\/session\/uploads\/earlier\//);
  assert.match(handoverPreamble("x", "y", false), /couldn't be summarised/);
});

test("hand-over items read well in the history a new session gets", () => {
  const into: ChatItem = { id: "h", type: "handover", direction: "in", otherId: "o", otherTitle: "WMET website", at: 1, summary: "Goal: a site", files: [] };
  const out: ChatItem = { id: "h2", type: "handover", direction: "out", otherId: "n", otherTitle: "WMET website (continued)", at: 2 };
  assert.match(historyText([into]), /SUMMARY OF THE EARLIER CHAT "WMET website":\nGoal: a site/);
  assert.equal(historyText([out]), "");
});

// ---- Trusted actions ----

test("only deploys of one project and one domain's DNS can be trusted", () => {
  assert.deepEqual(trustOffer("vercel_deploy", { project_name: "WMET Site", site_id: "s" }), {
    kind: "vercel_deploy",
    target: "wmet-site",
    label: 'deploys of the Vercel project "wmet-site"',
    durations: ["hour", "day", "always"],
  });
  assert.equal(trustOffer("hostinger_restore_dns", { domain: "https://WMET.co.uk/" })?.target, "wmet.co.uk");
  assert.deepEqual(trustOffer("hostinger_point_to_vercel", { domain: "wmet.co.uk", project_name: "x" })?.durations, ["hour", "day"]);
  // A website on Cloudflare: by the same site name the deploy uses
  assert.deepEqual(trustOffer("cloudflare_deploy", { site_name: "Bean & Brew", site_id: "s" }), {
    kind: "cloudflare_deploy",
    target: "bean-brew",
    label: 'deploys of the Cloudflare site "bean-brew"',
    durations: ["hour", "day", "always"],
  });
  // Everything else always asks
  for (const name of ["vercel_add_domain", "vercel_add_path", "vercel_remove_path", "cloudflare_add_domain", "cloudflare_add_path", "cloudflare_remove_path", "gmail_send", "site_publish_production", "api_request", "hostinger_dns_update"]) assert.equal(trustOffer(name, { domain: "wmet.co.uk" }), null);
  // A domain the tool would refuse isn't trusted either
  assert.equal(trustOffer("hostinger_restore_dns", { domain: "not a domain" }), null);
});

test("trusts end after an hour or a day; only deploys can be trusted until removed", () => {
  const now = Date.parse("2026-12-08T10:00:00Z");
  assert.equal(trustExpiry("dns", "hour", now), "2026-12-08T11:00:00.000Z");
  assert.equal(trustExpiry("vercel_deploy", "day", now), "2026-12-09T10:00:00.000Z");
  assert.equal(trustExpiry("vercel_deploy", "always", now), null);
  assert.equal(trustExpiry("cloudflare_deploy", "always", now), null);
  assert.throws(() => trustExpiry("dns", "always", now), /hour or a day/);
});
