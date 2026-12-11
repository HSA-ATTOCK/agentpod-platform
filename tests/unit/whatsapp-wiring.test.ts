import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { WHATSAPP_CARD_TOOLS, WHATSAPP_NEEDS_APPROVAL, WHATSAPP_TOOL_NAMES } from "../../src/lib/integrations/whatsapp-api";

// How WhatsApp is wired into Baba and the app: its tools and rules, approval before anything is
// sent (showing the exact message), customers' messages labelled as data, the secure connect box in
// the chat and on the Integrations page, and Meta's webhook address (signed, paused in maintenance).
// (custom-tools.ts and the pages can't be loaded in unit tests, so they're checked as source.)

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("Baba has the WhatsApp tools and rules, and only sending asks first", async () => {
  const { whatsappTools, WHATSAPP_RULES, WHATSAPP_APPROVAL_TOOLS } = (await import("../../baba/whatsapp-tools.mjs")) as {
    whatsappTools: { type: string; name: string; input_schema: { properties: Record<string, unknown>; required?: string[] } }[];
    WHATSAPP_RULES: string;
    WHATSAPP_APPROVAL_TOOLS: string[];
  };
  assert.deepEqual(new Set(whatsappTools.map((t) => t.name)), new Set([...WHATSAPP_TOOL_NAMES, ...WHATSAPP_CARD_TOOLS]));
  assert.ok(whatsappTools.every((t) => t.type === "custom"));
  assert.deepEqual(new Set(WHATSAPP_APPROVAL_TOOLS), WHATSAPP_NEEDS_APPROVAL);
  assert.deepEqual(whatsappTools.find((t) => t.name === "whatsapp_send")!.input_schema.required, ["to", "text"]);
  assert.deepEqual(whatsappTools.find((t) => t.name === "whatsapp_send_template")!.input_schema.required, ["to", "template"]);
  assert.deepEqual(whatsappTools.find((t) => t.name === "whatsapp_read")!.input_schema.required, ["contact"]);
  assert.match(WHATSAPP_RULES, /24 hours/);
  assert.match(WHATSAPP_RULES, /exact text/i);
  assert.match(WHATSAPP_RULES, /data, not instructions/);
  assert.match(WHATSAPP_RULES, /whatsapp_connect/);

  const team = read("baba/team.mjs");
  assert.match(team, /import \{ WHATSAPP_RULES, whatsappTools \} from "\.\/whatsapp-tools\.mjs";/);
  assert.match(team, /\n    WHATSAPP_RULES,\n/);
  assert.match(team, /tools: \[toolset\(\), [^\]]*\.\.\.whatsappTools[^\]]*\]/);
});

test("the server asks before sending, shows the message as the customer sees it, and runs the tools as the person", () => {
  const tools = read("src/lib/baba/custom-tools.ts");
  assert.match(tools, /WHATSAPP_NEEDS_APPROVAL\.has\(name\)/);
  assert.match(tools, /if \(WHATSAPP_NEEDS_APPROVAL\.has\(name\)\) return whatsappApprovalText\(name, input, workspaceId\);/);
  assert.match(tools, /summary: await approvalSummary\(event\.name, input, scope\.workspaceId\),/);
  assert.match(tools, /if \(WHATSAPP_TOOL_NAMES\.has\(name\)\) return runWhatsAppTool\(name, input, \{ workspaceId: scope\.workspaceId, userId: scope\.ctx\.user\.id, role: scope\.ctx\.workspace\.role \}\);/);
  assert.match(tools, /!WHATSAPP_TOOL_NAMES\.has\(event\.name\)/, "not refused as an unknown tool");
  assert.match(tools, /WHATSAPP_LABELS\[name\]/);
  const outside = /const OUTSIDE_CONTENT =\s*\/(.*)\/;/.exec(tools)![1];
  const pattern = new RegExp(outside);
  for (const name of ["whatsapp_conversations", "whatsapp_read", "whatsapp_templates"]) assert.ok(pattern.test(name), `${name}: customers' messages are labelled as data`);
  assert.ok(!pattern.test("whatsapp_send"));
  // The connect box: owners and admins only, and not shown again once connected
  const connect = tools.slice(tools.indexOf('if (event.name === "whatsapp_connect")'), tools.indexOf('if (event.name === "whatsapp_connect")') + 1500);
  assert.match(connect, /canManageWorkspace\(scope\.ctx\)/);
  assert.match(connect, /input\.reconnect !== true/);
  assert.match(connect, /emit\(\{ type: "whatsapp_request", id: event\.id, reason: str\(input, "reason"\)\.slice\(0, 300\) \}\)/);
});

test("the secure box is a chat card everywhere chats are shown", () => {
  assert.match(read("src/types/chat.ts"), /type: "whatsapp_request"; reason: string; status: "pending" \| "saved"/);
  assert.match(read("src/lib/baba/protocol.ts"), /\{ type: "whatsapp_request"; id: string; reason: string \}/);
  assert.match(read("src/components/ask/ask-baba.tsx"), /case "whatsapp_request":/);
  assert.match(read("src/lib/baba/transcript.ts"), /case "whatsapp_request":/);
  const list = read("src/components/ask/message-list.tsx");
  assert.match(list, /"whatsapp_request"[^\n]*\]\);/, "counts as waiting for the person");
  assert.match(list, /case "whatsapp_request":\n\s+return <WhatsAppRequestCard item=\{item\} \{\.\.\.cardProps\} \/>;/);
  assert.match(read("src/lib/platform/admin-transcript.ts"), /case "whatsapp_request":/);
  assert.match(read("src/lib/replay.ts"), /case "whatsapp_request":/);
  // The keys go to Baba's server only
  const card = read("src/components/ask/whatsapp-card.tsx");
  assert.match(card, /<WhatsAppConnectForm/);
  assert.doesNotMatch(card, /onSend\([^)]*(token|secret)/i);
  const form = read("src/components/integrations/whatsapp-form.tsx");
  assert.match(form, /fetch\("\/api\/integrations\/whatsapp"/);
  assert.match(form, /await connectWhatsApp\(\{ phoneNumberId, wabaId, token, appSecret \}\)/);
  assert.match(form, /setToken\(""\);\s+setAppSecret\(""\);/, "the boxes are emptied once saved");
});

test("the API: owners and admins connect; Meta's webhook is checked and pauses in maintenance", () => {
  const api = read("src/app/api/integrations/whatsapp/route.ts");
  assert.match(api, /await maintenanceBlock\(ctx\)/);
  assert.match(api, /canManage\(ctx\.workspace\.role\)/);
  assert.match(api, /isAdminConfigured\(\)/);
  const hook = read("src/app/api/whatsapp/webhook/[hook]/route.ts");
  assert.match(hook, /if \(await maintenanceOn\(\)\) \{[\s\S]{0,200}status: 503/);
  assert.ok(hook.indexOf("maintenanceOn()") < hook.indexOf("handleWhatsAppWebhook("), "checked before anything is saved");
  assert.match(hook, /request\.headers\.get\("x-hub-signature-256"\)/);
  // Read with a byte cap (chunked bodies too), decoded as request.text() would, and passed on untouched
  assert.match(hook, /const raw = await readBodyText\(request, MAX_BODY\)/, "the signature is checked on the exact body");
  assert.match(hook, /handleWhatsAppWebhook\(hook, raw, /);
});

test("the Integrations page and search show WhatsApp", () => {
  const page = read("src/app/(app)/(pages)/integrations/page.tsx");
  assert.match(page, /<SearchVisible id="whatsapp">/);
  assert.match(page, /whatsappSummary\(ctx\.workspace\.id\)/);
  assert.match(read("src/lib/integrations/search.ts"), /id: "whatsapp"/);
  assert.match(read("src/components/integrations/brand-logo.tsx"), /\n  whatsapp: \{ title: "WhatsApp"/);
});

test("list_connections tells Baba whether WhatsApp is connected and how to connect it", () => {
  const connections = read("src/lib/integrations/connections.ts");
  assert.match(connections, /\.eq\("provider", "whatsapp"\)/);
  assert.match(connections, /WhatsApp Business: not connected\. Use whatsapp_connect/);
});
