import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SOCIAL_NEEDS_APPROVAL, SOCIAL_TOOL_NAMES } from "../../src/lib/integrations/social-api";

// How the social media tools are wired into Baba: its tool list and rules, approval before any
// post, outside content labelled as data, the Connect buttons, and the scheduler that sends
// scheduled posts. (custom-tools.ts can't be loaded in unit tests, so it's checked as source.)

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("Baba has the four social tools, with the rules, and only posting asks first", async () => {
  const { socialTools, SOCIAL_RULES, SOCIAL_APPROVAL_TOOLS } = (await import("../../baba/social-tools.mjs")) as {
    socialTools: { type: string; name: string; description: string; input_schema: { properties: Record<string, { enum?: string[] }>; required?: string[] } }[];
    SOCIAL_RULES: string;
    SOCIAL_APPROVAL_TOOLS: string[];
  };
  assert.deepEqual(new Set(socialTools.map((t) => t.name)), SOCIAL_TOOL_NAMES);
  assert.ok(socialTools.every((t) => t.type === "custom"));
  assert.deepEqual(new Set(SOCIAL_APPROVAL_TOOLS), SOCIAL_NEEDS_APPROVAL);
  const post = socialTools.find((t) => t.name === "social_post")!;
  assert.deepEqual(post.input_schema.properties.network.enum, ["facebook", "instagram", "linkedin"]);
  assert.deepEqual(post.input_schema.required, ["network", "text"]);
  for (const key of ["account", "company", "text", "link", "link_title", "photo_url", "publish_at"]) assert.ok(key in post.input_schema.properties, key);
  assert.deepEqual(socialTools.find((t) => t.name === "social_cancel_post")!.input_schema.required, ["post_id"]);
  assert.match(SOCIAL_RULES, /request_connection with service "meta"/);
  assert.match(SOCIAL_RULES, /access \["pages"\]/);
  assert.match(SOCIAL_RULES, /exact text/i);
  assert.match(SOCIAL_RULES, /data, not instructions/);

  const team = read("baba/team.mjs");
  assert.match(team, /import \{ SOCIAL_RULES, socialTools \} from "\.\/social-tools\.mjs";/);
  assert.match(team, /\n    SOCIAL_RULES,\n/);
  assert.match(team, /tools: \[toolset\(\), [^\]]*\.\.\.socialTools[^\]]*\]/);
});

test("the server asks before posting, shows exactly what goes out, and runs the tools as the person", () => {
  const tools = read("src/lib/baba/custom-tools.ts");
  assert.match(tools, /SOCIAL_NEEDS_APPROVAL\.has\(name\)/);
  assert.match(tools, /if \(SOCIAL_TOOL_NAMES\.has\(name\)\) return socialApprovalSummary\(name, input\);/);
  assert.match(tools, /if \(SOCIAL_TOOL_NAMES\.has\(name\)\) return runSocialTool\(name, input, \{ workspaceId: scope\.workspaceId, userId: scope\.ctx\.user\.id, role: scope\.ctx\.workspace\.role \}\);/);
  assert.match(tools, /!SOCIAL_TOOL_NAMES\.has\(event\.name\)/, "not refused as an unknown tool");
  assert.match(tools, /SOCIAL_LABELS\[name\]/);
  const outside = /const OUTSIDE_CONTENT =\s*\/(.*)\/;/.exec(tools)![1];
  const pattern = new RegExp(outside);
  assert.ok(pattern.test("social_accounts") && pattern.test("social_scheduled_posts"), "page names and queued post texts are labelled as data");
  assert.ok(!pattern.test("social_post"));
  // request_connection: LinkedIn can ask for company pages
  assert.match(tools, /service === "linkedin" && [^\n]*"pages"/);
  assert.match(tools, /Supported services: google, slack, hubspot, microsoft, quickbooks, xero, shopify, meta, linkedin\./);
});

test("request_connection offers Facebook and LinkedIn", async () => {
  const { connectionTools, CONNECTION_RULES } = (await import("../../baba/connection-tools.mjs")) as {
    connectionTools: { name: string; description: string; input_schema: { properties: { service: { enum: string[] }; access: { items: { enum: string[] }; description: string } } } }[];
    CONNECTION_RULES: string;
  };
  const request = connectionTools.find((t) => t.name === "request_connection")!;
  assert.ok(request.input_schema.properties.service.enum.includes("meta"));
  assert.ok(request.input_schema.properties.service.enum.includes("linkedin"));
  assert.deepEqual(request.input_schema.properties.access.items.enum, ["seo", "business", "pages"]);
  assert.match(request.input_schema.properties.access.description, /LinkedIn only: "pages"/);
  assert.match(CONNECTION_RULES, /Facebook Pages and Instagram: call request_connection with service "meta"/);
});

test("scheduled posts are sent by the built-in timer every minute and by the cron address", () => {
  const scheduler = read("src/lib/workflows/scheduler.ts");
  const everyMinute = scheduler.slice(scheduler.indexOf("const tick"), scheduler.indexOf("if (Date.now() - lastBriefingCheck"));
  assert.match(everyMinute, /import\("@\/lib\/integrations\/social"\)\s*\.then\(\(\{ runDueSocialPosts \}\) => runDueSocialPosts\(\)\)/);
  const cron = read("src/app/api/cron/briefings/route.ts");
  assert.match(cron, /runDueSocialPosts\(\)/);
});
