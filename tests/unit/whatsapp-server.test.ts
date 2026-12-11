import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

// WhatsApp Business on the server (src/lib/integrations/whatsapp.ts) against the stand-in database:
// connecting a number (keys saved encrypted, never returned), Meta's webhook (checked signature,
// each message saved once, owners and admins told), delivery updates, reading chats, the 24-hour
// rule for free text, templates, and one workspace never seeing another's messages.
// Meta is a fake; nothing real is contacted.

const SERVER = fileURLToPath(new URL("../fixtures/mock-supabase/server.cjs", import.meta.url));
const port = 59600 + Math.floor(Math.random() * 300);
const rest = `http://127.0.0.1:${port}/rest/v1`;
let mock: ChildProcess;

type WhatsApp = typeof import("../../src/lib/integrations/whatsapp");
let wa: WhatsApp;

const WS = randomUUID();
const OTHER_WS = randomUUID();
const EMPTY_WS = randomUUID();
const OWNER = randomUUID();
const ADMIN = randomUUID();
const MEMBER = randomUUID();
const VIEWER = randomUUID();
const NOW = new Date("2026-12-11T10:00:00Z");
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const secs = (d: Date) => String(Math.floor(d.getTime() / 1000));

const PHONE_ID = "1234567890";
const WABA = "9876543210";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const TOKEN = "EAAG-system-user-token-0123456789";
const SAM = "447700900123";

type Call = { method: string; path: string; auth: string | null; body: Record<string, unknown> | null };
let calls: Call[] = [];
let sent = 0;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const TEMPLATES = [
  {
    name: "order_update",
    language: "en_GB",
    status: "APPROVED",
    category: "UTILITY",
    components: [{ type: "BODY", text: "Hi {{1}}, your order {{2}} is ready to collect." }],
  },
  { name: "spring_sale", language: "en_GB", status: "PENDING", category: "MARKETING", components: [{ type: "BODY", text: "Sale!" }] },
];
const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
  calls.push({ method: init?.method ?? "GET", path: url.pathname, auth: new Headers(init?.headers).get("Authorization"), body });
  if (new Headers(init?.headers).get("Authorization") !== `Bearer ${TOKEN}`) return reply({ error: { code: 190, message: "Invalid OAuth access token" } }, 401);
  const path = url.pathname.replace(/^\/v\d+\.\d+/, "");
  if (path === `/${PHONE_ID}`) return reply({ id: PHONE_ID, display_phone_number: "+44 20 7946 0000", verified_name: "Sam's Bakery", quality_rating: "GREEN" });
  if (path === `/${WABA}/phone_numbers`) return reply({ data: [{ id: PHONE_ID }] });
  if (path === `/${WABA}/subscribed_apps`) return reply({ success: true });
  if (path === `/${WABA}/message_templates`) return reply({ data: TEMPLATES });
  if (path === `/${PHONE_ID}/messages`) return reply({ messages: [{ id: `wamid.OUT${++sent}` }] });
  return reply({ error: { message: `unexpected ${path}` } }, 500);
};
const deps = { fetch: fakeFetch };
const who = (role = "owner", user = OWNER, workspaceId = WS) => ({ user: { id: user, email: `e2e-${role}@baba.test` }, workspace: { id: workspaceId, role } });
const toolScope = (role = "owner", user = OWNER, workspaceId = WS, now = NOW) => ({ workspaceId, userId: user, role, now, deps });

async function insert(table: string, row: Record<string, unknown>) {
  const response = await fetch(`${rest}/${table}`, { method: "POST", headers: { "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify([row]) });
  assert.ok(response.ok, `saving to ${table} answered ${response.status}`);
  return ((await response.json()) as { id: string }[])[0];
}
async function rows<T = Record<string, unknown>>(table: string, query: string) {
  return (await (await fetch(`${rest}/${table}?${query}`)).json()) as T[];
}
type MessageRow = { workspace_id: string; wa_message_id: string; direction: string; contact_wa_id: string; contact_name: string | null; body: string; status: string; error: string | null; sent_by: string | null; created_at: string };
const messages = (workspaceId = WS) => rows<MessageRow>("whatsapp_messages", `workspace_id=eq.${workspaceId}&order=created_at.asc`);
type NoteRow = { user_id: string; title: string; body: string; link: string | null; kind: string };
const notes = (userId: string) => rows<NoteRow>("notifications", `user_id=eq.${userId}`);
type IntegrationRow = { id: string; label: string; config: Record<string, string> };

const sign = (raw: string, secret = APP_SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
function webhookBody(phoneNumberId: string, value: Record<string, unknown>) {
  return JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: WABA, changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: phoneNumberId }, ...value } }] }] });
}
const incoming = (id: string, from: string, body: string, at: Date, name = "Sam Customer") =>
  webhookBody(PHONE_ID, { contacts: [{ profile: { name }, wa_id: from }], messages: [{ from, id, timestamp: secs(at), type: "text", text: { body } }] });
const statusUpdate = (id: string, status: string, errors?: unknown[]) =>
  webhookBody(PHONE_ID, { statuses: [{ id, status, timestamp: secs(NOW), recipient_id: SAM, ...(errors ? { errors } : {}) }] });

let hook = "";
let verifyToken = "";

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
  process.env.SUPABASE_SECRET_KEY = "whatsapp-test-key-0123456789";
  process.env.NEXT_PUBLIC_SITE_URL = "https://baba.example.test";
  delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
  wa = await import("../../src/lib/integrations/whatsapp");
  for (const [user, role] of [
    [OWNER, "owner"],
    [ADMIN, "admin"],
    [MEMBER, "member"],
    [VIEWER, "viewer"],
  ]) {
    await insert("workspace_members", { workspace_id: WS, user_id: user, role });
  }
});
after(() => {
  mock?.kill();
});

const good = { phoneNumberId: PHONE_ID, wabaId: WABA, token: TOKEN, appSecret: APP_SECRET };

test("connecting checks the details before asking Meta, and refuses a number from another account", async () => {
  calls = [];
  await assert.rejects(wa.connectWhatsApp(who(), { ...good, phoneNumberId: "+44 20 7946 0000" }, deps), /Phone number ID/);
  await assert.rejects(wa.connectWhatsApp(who(), { ...good, appSecret: "not-a-secret" }, deps), /App secret/);
  await assert.rejects(wa.connectWhatsApp(who(), { ...good, token: "short" }, deps), /access token/);
  assert.equal(calls.length, 0, "nothing was sent to Meta");
  await assert.rejects(wa.connectWhatsApp(who(), { ...good, wabaId: "1111111111" }, deps), /isn't in that WhatsApp Business Account|WhatsApp said/);
  await assert.rejects(wa.connectWhatsApp(who(), { ...good, token: "EAAG-a-wrong-token-0000000000" }, deps), /access token/);
  await assert.rejects(wa.connectWhatsApp(who("member", MEMBER), good, deps), /owners and admins/);
  assert.equal((await rows("integrations", `workspace_id=eq.${WS}&provider=eq.whatsapp`)).length, 0, "nothing saved");
});

test("connecting saves the keys encrypted, subscribes the app, and gives the webhook details (never the keys)", async () => {
  calls = [];
  const result = await wa.connectWhatsApp(who(), good, deps);
  assert.equal(result.number, "+44 20 7946 0000");
  assert.equal(result.name, "Sam's Bakery");
  assert.match(result.webhookUrl, /^https:\/\/baba\.example\.test\/api\/whatsapp\/webhook\/[A-Za-z0-9_-]{24}$/);
  assert.match(result.verifyToken, /^[A-Za-z0-9_-]{24}$/);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${TOKEN}|${APP_SECRET}`));
  assert.ok(calls.some((c) => c.method === "POST" && c.path.endsWith(`/${WABA}/subscribed_apps`)), "the app gets this account's messages");
  const [row] = await rows<IntegrationRow>("integrations", `workspace_id=eq.${WS}&provider=eq.whatsapp`);
  assert.equal(row.label, "Sam's Bakery (+44 20 7946 0000)");
  assert.equal(row.config.phoneNumberId, PHONE_ID);
  assert.equal(row.config.wabaId, WABA);
  const [cred] = await rows<{ secret_enc: string; access_token_enc: string }>("integration_credentials", `integration_id=eq.${row.id}`);
  assert.doesNotMatch(JSON.stringify(cred), new RegExp(`${TOKEN}|${APP_SECRET}`), "stored encrypted");
  const { decrypt } = await import("../../src/lib/integrations/crypto");
  assert.equal(decrypt(cred.secret_enc), APP_SECRET);
  assert.equal(decrypt(cred.access_token_enc), TOKEN);
  hook = result.webhookUrl.split("/").pop() ?? "";
  verifyToken = result.verifyToken;

  // Connecting again (a new token) keeps the webhook address and verify token, so Meta's settings still work
  const again = await wa.connectWhatsApp(who("admin", ADMIN), good, deps);
  assert.equal(again.webhookUrl, result.webhookUrl);
  assert.equal(again.verifyToken, verifyToken);
  assert.equal((await rows("integrations", `workspace_id=eq.${WS}&provider=eq.whatsapp`)).length, 1);
  const summary = await wa.whatsappSummary(WS);
  assert.equal(summary?.webhookUrl, result.webhookUrl);
  assert.equal(summary?.verified, false);
  assert.doesNotMatch(JSON.stringify(summary), new RegExp(`${TOKEN}|${APP_SECRET}`));
});

test("Meta's webhook check: only the right verify token gets the challenge back", async () => {
  const check = (params: Record<string, string>, id = hook) => wa.verifyWhatsAppWebhook(id, new URLSearchParams(params));
  assert.deepEqual(await check({ "hub.mode": "subscribe", "hub.verify_token": verifyToken, "hub.challenge": "1158201444" }), { status: 200, body: "1158201444" });
  assert.equal((await check({ "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "1" })).status, 403);
  assert.equal((await check({ "hub.mode": "unsubscribe", "hub.verify_token": verifyToken, "hub.challenge": "1" })).status, 403);
  assert.equal((await check({ "hub.mode": "subscribe", "hub.verify_token": verifyToken, "hub.challenge": "1" }, "A".repeat(24))).status, 404);
  assert.equal((await check({ "hub.mode": "subscribe", "hub.verify_token": verifyToken, "hub.challenge": "1" }, "../../etc")).status, 404);
  assert.equal((await wa.whatsappSummary(WS))?.verified, true);
});

test("an incoming message needs Meta's signature, is saved once, and owners and admins hear about it", async () => {
  const raw = incoming("wamid.IN1", SAM, "Do you have a table for 4 tonight?", minutes(-30));
  assert.equal((await wa.handleWhatsAppWebhook(hook, raw, null)).status, 401);
  assert.equal((await wa.handleWhatsAppWebhook(hook, raw, sign(raw, "ffffffffffffffffffffffffffffffff"))).status, 401);
  assert.equal((await wa.handleWhatsAppWebhook("B".repeat(24), raw, sign(raw))).status, 404);
  assert.equal((await messages()).length, 0, "nothing saved without a good signature");

  assert.equal((await wa.handleWhatsAppWebhook(hook, raw, sign(raw))).status, 200);
  // Meta sends it again (it does, when it isn't sure): still saved once, told once
  assert.equal((await wa.handleWhatsAppWebhook(hook, raw, sign(raw))).status, 200);
  const saved = await messages();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].direction, "in");
  assert.equal(saved[0].contact_wa_id, SAM);
  assert.equal(saved[0].contact_name, "Sam Customer");
  assert.equal(saved[0].body, "Do you have a table for 4 tonight?");
  assert.equal(saved[0].created_at, minutes(-30).toISOString());
  for (const user of [OWNER, ADMIN]) {
    const got = await notes(user);
    assert.equal(got.length, 1, "told once");
    assert.equal(got[0].title, "New WhatsApp message from Sam Customer");
    assert.match(got[0].body, /table for 4/);
    assert.match(got[0].link ?? "", /^\/ask\?prompt=/);
  }
  assert.equal((await notes(MEMBER)).length, 0);

  // A second message soon after isn't another notification
  const next = incoming("wamid.IN2", SAM, "Around 7pm", minutes(-29));
  assert.equal((await wa.handleWhatsAppWebhook(hook, next, sign(next))).status, 200);
  assert.equal((await messages()).length, 2);
  assert.equal((await notes(OWNER)).length, 1);

  // A message for another number on the same app isn't this workspace's
  const elsewhere = webhookBody("5555555555", { messages: [{ from: SAM, id: "wamid.ELSE", timestamp: secs(NOW), type: "text", text: { body: "Hi" } }] });
  assert.equal((await wa.handleWhatsAppWebhook(hook, elsewhere, sign(elsewhere))).status, 200);
  assert.equal((await messages()).length, 2);
});

test("reading chats: the list, one conversation, and whether free text is still allowed", async () => {
  const old = incoming("wamid.OLD", "14155550100", "Thanks for yesterday", minutes(-60 * 30), "Alex");
  await wa.handleWhatsAppWebhook(hook, old, sign(old));
  const list = await wa.runWhatsAppTool("whatsapp_conversations", {}, toolScope("member", MEMBER));
  assert.equal(list.isError, false, list.text);
  assert.match(list.text, /Sam's Bakery \(\+44 20 7946 0000\)/);
  assert.match(list.text, /Sam Customer \(\+447700900123\)[^\n]*Around 7pm[^\n]*can reply freely/);
  assert.match(list.text, /Alex \(\+14155550100\)[^\n]*needs a template/);
  assert.ok(list.text.indexOf("Sam Customer") < list.text.indexOf("Alex"), "newest first");

  const chat = await wa.runWhatsAppTool("whatsapp_read", { contact: "+44 7700 900123" }, toolScope("viewer", VIEWER));
  assert.equal(chat.isError, false, chat.text);
  assert.ok(chat.text.indexOf("table for 4") < chat.text.indexOf("Around 7pm"), "oldest first");
  assert.match(chat.text, /Sam Customer: Do you have a table for 4 tonight\?/);

  // Another workspace sees nothing of this
  const other = await wa.runWhatsAppTool("whatsapp_read", { contact: SAM }, toolScope("owner", OWNER, OTHER_WS));
  assert.equal(other.isError, true);
  assert.match(other.text, /isn't connected/);
});

test("sending free text: within 24 hours of their last message, approved, and recorded", async () => {
  calls = [];
  const result = await wa.runWhatsAppTool("whatsapp_send", { to: "+44 7700 900123", text: "Yes! A table for 4 at 7pm is booked." }, toolScope("member", MEMBER));
  assert.equal(result.isError, false, result.text);
  assert.match(result.text, /Sent to Sam Customer \(\+447700900123\)/);
  const call = calls.find((c) => c.path.endsWith(`/${PHONE_ID}/messages`));
  assert.equal(call?.auth, `Bearer ${TOKEN}`);
  assert.deepEqual(call?.body?.text, { preview_url: true, body: "Yes! A table for 4 at 7pm is booked." });
  const out = (await messages()).find((m) => m.direction === "out");
  assert.equal(out?.status, "sent");
  assert.equal(out?.sent_by, MEMBER);
  assert.equal(out?.contact_wa_id, SAM);
});

test("free text more than 24 hours after their last message is refused (a template is needed); viewers can't send", async () => {
  calls = [];
  const late = await wa.runWhatsAppTool("whatsapp_send", { to: "+1 415 555 0100", text: "Hello again" }, toolScope());
  assert.equal(late.isError, true);
  assert.match(late.text, /24 hours[\s\S]*template/);
  const never = await wa.runWhatsAppTool("whatsapp_send", { to: "+33 6 12 34 56 78", text: "Hello" }, toolScope());
  assert.equal(never.isError, true);
  assert.match(never.text, /hasn't written|template/);
  const viewer = await wa.runWhatsAppTool("whatsapp_send", { to: SAM, text: "Hi" }, toolScope("viewer", VIEWER));
  assert.equal(viewer.isError, true);
  assert.match(viewer.text, /Viewers/);
  const tooLong = await wa.runWhatsAppTool("whatsapp_send", { to: SAM, text: "x".repeat(5000) }, toolScope());
  assert.equal(tooLong.isError, true);
  assert.equal(calls.filter((c) => c.path.endsWith("/messages")).length, 0, "nothing was sent");
});

test("templates: listed with what they need, sent with the values, recorded as the customer sees them", async () => {
  const listed = await wa.runWhatsAppTool("whatsapp_templates", {}, toolScope());
  assert.equal(listed.isError, false, listed.text);
  assert.match(listed.text, /order_update \(en_GB, utility\): needs 2 values[\s\S]*Hi \{\{1\}\}, your order \{\{2\}\}/);
  assert.match(listed.text, /spring_sale[^\n]*isn't approved/);

  calls = [];
  const result = await wa.runWhatsAppTool("whatsapp_send_template", { to: "+1 415 555 0100", template: "order_update", values: ["Alex", "#1042"] }, toolScope());
  assert.equal(result.isError, false, result.text);
  const call = calls.find((c) => c.path.endsWith(`/${PHONE_ID}/messages`));
  assert.deepEqual(call?.body?.template, {
    name: "order_update",
    language: { code: "en_GB" },
    components: [{ type: "body", parameters: [{ type: "text", text: "Alex" }, { type: "text", text: "#1042" }] }],
  });
  const out = (await messages()).find((m) => m.direction === "out" && m.contact_wa_id === "14155550100");
  assert.equal(out?.body, "Hi Alex, your order #1042 is ready to collect.");

  const unknown = await wa.runWhatsAppTool("whatsapp_send_template", { to: SAM, template: "nope", values: [] }, toolScope());
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /no approved template called "nope"[\s\S]*order_update/);
  const wrong = await wa.runWhatsAppTool("whatsapp_send_template", { to: SAM, template: "order_update", values: ["Sam"] }, toolScope());
  assert.match(wrong.text, /needs 2 values/);
  const pending = await wa.runWhatsAppTool("whatsapp_send_template", { to: SAM, template: "spring_sale", values: [] }, toolScope());
  assert.match(pending.text, /isn't approved/);
});

test("the approval for a template shows the message exactly as the customer will see it", async () => {
  const text = await wa.whatsappApprovalText("whatsapp_send_template", { to: SAM, template: "order_update", values: ["Sam", "#7"] }, WS, deps);
  assert.equal(text, 'Send the WhatsApp template "order_update" to +447700900123: "Hi Sam, your order #7 is ready to collect."');
  // If Meta can't be reached, the approval still shows what's known
  const offline = await wa.whatsappApprovalText("whatsapp_send_template", { to: SAM, template: "order_update", values: ["Sam", "#7"] }, WS, {
    fetch: async () => {
      throw new Error("offline");
    },
  });
  assert.match(offline, /with the values: "Sam", "#7"/);
});

test("delivery updates move forward only, and a failure tells the person who sent it", async () => {
  const [out] = (await messages()).filter((m) => m.direction === "out" && m.contact_wa_id === SAM);
  const update = async (status: string, errors?: unknown[]) => {
    const raw = statusUpdate(out.wa_message_id, status, errors);
    assert.equal((await wa.handleWhatsAppWebhook(hook, raw, sign(raw))).status, 200);
    return (await messages()).find((m) => m.wa_message_id === out.wa_message_id);
  };
  assert.equal((await update("delivered"))?.status, "delivered");
  assert.equal((await update("read"))?.status, "read");
  assert.equal((await update("delivered"))?.status, "read", "never backwards");
  const failed = await update("failed", [{ code: 131026, title: "Message undeliverable" }]);
  assert.equal(failed?.status, "failed");
  assert.match(failed?.error ?? "", /couldn't be delivered/);
  const told = await notes(MEMBER);
  assert.equal(told.length, 1);
  assert.equal(told[0].title, "A WhatsApp message didn't arrive");
  assert.match(told[0].body, /Sam Customer[\s\S]*couldn't be delivered/);
});

test("before WhatsApp is connected, Baba is told to show the connect box", async () => {
  const result = await wa.runWhatsAppTool("whatsapp_conversations", {}, toolScope("owner", OWNER, EMPTY_WS));
  assert.equal(result.isError, true);
  assert.match(result.text, /whatsapp_connect/);
});

test("disconnecting removes the keys and the webhook stops accepting messages", async () => {
  await wa.disconnectWhatsApp(who());
  assert.equal((await rows("integrations", `workspace_id=eq.${WS}&provider=eq.whatsapp`)).length, 0);
  const raw = incoming("wamid.AFTER", SAM, "Hello?", NOW);
  assert.equal((await wa.handleWhatsAppWebhook(hook, raw, sign(raw))).status, 404);
  assert.equal((await messages()).filter((m) => m.wa_message_id === "wamid.AFTER").length, 0);
});
