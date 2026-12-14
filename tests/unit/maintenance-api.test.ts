import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { maintenanceBlock, maintenanceFor } from "../../src/lib/platform/maintenance";

/** A stand-in for the signed-in person's database client: answers the platform settings row. */
function person({ admin = false, maintenance = false, readable = true } = {}) {
  const reads: string[] = [];
  const supabase = {
    from(table: string) {
      reads.push(table);
      const row = table === "platform_settings" && readable ? { id: 1, maintenance_mode: maintenance, maintenance_message: "Back by 3pm.", require_approval: true, announcement: null, default_monthly_limit_usd: 50, default_task_cap_usd: 5 } : null;
      const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: row, error: null }) };
      return chain;
    },
  };
  const ctx = { supabase, isPlatformAdmin: admin, user: { id: "11111111-1111-4111-8111-111111111111", email: "e2e-maint@baba.test" } };
  return { ctx: ctx as unknown as Parameters<typeof maintenanceBlock>[0], reads };
}

test("maintenance on: anyone but a platform administrator gets 503 with the administrator's message", async () => {
  const { ctx } = person({ maintenance: true });
  const response = await maintenanceBlock(ctx);
  assert.ok(response, "blocked");
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Retry-After"), "300");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { error: "Back by 3pm.", maintenance: true });
  assert.equal(await maintenanceFor(ctx), "Back by 3pm.");
});

test("maintenance on: platform administrators carry on (without even reading the settings)", async () => {
  const { ctx, reads } = person({ admin: true, maintenance: true });
  assert.equal(await maintenanceBlock(ctx), null);
  assert.deepEqual(reads, []);
});

test("maintenance off, or settings this person can't read: nothing is blocked", async () => {
  assert.equal(await maintenanceBlock(person({ maintenance: false }).ctx), null);
  assert.equal(await maintenanceBlock(person({ maintenance: true, readable: false }).ctx), null);
});

// ---- Every API route ----

const API = new URL("../../src/app/api/", import.meta.url).pathname;
function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? routeFiles(path) : name === "route.ts" ? [path] : [];
  });
}
const routes = routeFiles(API).map((path) => ({ name: relative(API, path).replace(/\/route\.ts$/, ""), source: readFileSync(path, "utf8") }));
const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;

test("every API route that loads the signed-in person checks maintenance mode right after", () => {
  const loaders = routes.filter((r) => /getAppContext\(/.test(r.source));
  assert.ok(loaders.length >= 30, `found ${loaders.length}`);
  for (const r of loaders) {
    const loads = count(r.source, /await getAppContext\(/g);
    const checks = count(r.source, /await maintenance(Block|For)\((ctx|app)\)/g);
    assert.equal(checks, loads, `${r.name}: ${loads} getAppContext call(s), ${checks} maintenance check(s)`);
  }
});

test("Baba's own routes check it through babaGate, administrators' through adminGate", () => {
  const conversations = readFileSync(new URL("../../src/lib/baba/conversations.ts", import.meta.url), "utf8");
  assert.match(conversations, /const down = await maintenanceBlock\(ctx\);\n\s+if \(down\) return \{ ok: false, response: down \};/);
  for (const r of routes.filter((x) => /babaGate\(/.test(x.source))) assert.doesNotMatch(r.source, /getAppContext\(/, r.name);
});

test("only these routes work without a signed-in person, and each was decided on for maintenance", () => {
  const signedIn = /getAppContext\(|babaGate\(|adminGate\(/;
  const open = routes.filter((r) => !signedIn.test(r.source)).map((r) => r.name).sort();
  // health: the load balancer; errors: error reports; forms and visits: customers' live websites; billing/webhook:
  // Stripe; waitlist and contact: the public pages; status: the public status page (it shows the maintenance): these keep working. hooks, cron and Meta's WhatsApp
  // webhook, and client review comments: paused (below).
  assert.deepEqual(open, ["billing/webhook", "contact", "cron/briefings", "cron/workflows", "errors", "forms/[slug]", "health", "hooks/[token]", "review/[token]", "status", "visits/[slug]", "waitlist", "whatsapp/webhook/[hook]"]);
});

test("while maintenance is on, webhooks and scheduled runs wait; tasks already running carry on", () => {
  const hook = readFileSync(new URL("../../src/app/api/hooks/[token]/route.ts", import.meta.url), "utf8");
  assert.match(hook, /if \(await maintenanceOn\(\)\) \{[\s\S]{0,200}status: 503/);
  assert.ok(hook.indexOf("maintenanceOn()") < hook.indexOf("runWorkflowFromWebhook("), "checked before the run starts");
  // WhatsApp messages wait too (Meta sends them again later); nothing is saved meanwhile
  const whatsapp = readFileSync(new URL("../../src/app/api/whatsapp/webhook/[hook]/route.ts", import.meta.url), "utf8");
  assert.equal((whatsapp.match(/if \(await maintenanceOn\(\)\)/g) ?? []).length, 2, "both the check and the messages");
  assert.ok(whatsapp.lastIndexOf("maintenanceOn()") < whatsapp.indexOf("handleWhatsAppWebhook("), "checked before anything is saved");
  const runner = readFileSync(new URL("../../src/lib/workflows/runner.ts", import.meta.url), "utf8");
  assert.match(runner, /if \(!schedulerReady\(\) \|\| \(await maintenanceOn\(\)\)\) return result\(\);/);
  for (const file of ["../../src/lib/briefing/briefing.ts", "../../src/lib/briefing/digest.ts", "../../src/lib/briefing/monthly.ts"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(source, /if \(!isAdminConfigured\(\) \|\| \(await maintenanceOn\(\)\)\) return \{ sent: 0 \};/, file);
  }
  const scheduler = readFileSync(new URL("../../src/lib/workflows/scheduler.ts", import.meta.url), "utf8");
  assert.doesNotMatch(scheduler, /maintenance/, "the follower of running tasks isn't paused");
  // Client review comments wait too (the page asks the client to try again in a few minutes)
  const review = readFileSync(new URL("../../src/app/api/review/[token]/route.ts", import.meta.url), "utf8");
  assert.ok(review.indexOf("maintenanceOn()") < review.indexOf("addReviewComment("), "checked before anything is saved");
});
