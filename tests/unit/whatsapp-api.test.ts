import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import {
  WhatsAppError,
  cleanNumber,
  createWhatsAppApi,
  formatNumber,
  inboundText,
  parseWebhook,
  renderTemplate,
  statusErrorText,
  templateProblem,
  verifySignature,
  whatsappApprovalSummary,
  type WhatsAppTemplate,
} from "../../src/lib/integrations/whatsapp-api";

// The WhatsApp Business (Cloud API) calls and checks, with no database: phone numbers, the webhook
// signature Meta adds, reading what Meta sends, templates, and errors in plain words. Meta is a
// fake here; nothing real is contacted.

test("phone numbers: international format only, digits kept, shown with a plus", () => {
  assert.equal(cleanNumber("+44 7700 900123"), "447700900123");
  assert.equal(cleanNumber("0044 (7700) 900-123"), "447700900123");
  assert.equal(cleanNumber("1-415-555-0100"), "14155550100");
  assert.equal(formatNumber("447700900123"), "+447700900123");
  // A local number (leading 0) can't be sent to: WhatsApp needs the country code
  assert.throws(() => cleanNumber("07700 900123"), (e: unknown) => e instanceof WhatsAppError && /country code/.test(e.message));
  assert.throws(() => cleanNumber("+12345"), WhatsAppError);
  assert.throws(() => cleanNumber("+1234567890123456"), WhatsAppError);
  assert.throws(() => cleanNumber("call me"), WhatsAppError);
});

test("the webhook signature must match the app secret (and nothing else passes)", () => {
  const secret = "0123456789abcdef0123456789abcdef";
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
  const good = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  assert.equal(verifySignature(body, good, secret), true);
  assert.equal(verifySignature(`${body} `, good, secret), false, "a changed body");
  assert.equal(verifySignature(body, good, "ffffffffffffffffffffffffffffffff"), false, "another app's secret");
  assert.equal(verifySignature(body, null, secret), false, "no signature");
  assert.equal(verifySignature(body, "sha256=abc", secret), false, "a short one");
  assert.equal(verifySignature(body, good.replace("sha256=", "sha1="), secret), false, "another kind");
});

const payload = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "WABA1",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "15550001111", phone_number_id: "1234567890" },
            contacts: [{ profile: { name: "Sam Customer" }, wa_id: "447700900123" }],
            messages: [
              { from: "447700900123", id: "wamid.A", timestamp: "1781172000", type: "text", text: { body: "Do you have a table for 4 tonight?" } },
              { from: "447700900123", id: "wamid.B", timestamp: "1781172060", type: "image", image: { caption: "This one", id: "media1" } },
            ],
          },
        },
        {
          field: "messages",
          value: {
            metadata: { phone_number_id: "1234567890" },
            statuses: [
              { id: "wamid.OUT1", status: "delivered", timestamp: "1781172100", recipient_id: "447700900123" },
              { id: "wamid.OUT2", status: "failed", timestamp: "1781172100", recipient_id: "447700900999", errors: [{ code: 131047, title: "Re-engagement message" }] },
            ],
          },
        },
        { field: "account_update", value: { event: "VERIFIED_ACCOUNT" } },
      ],
    },
  ],
};

test("reads incoming messages and delivery updates from what Meta sends", () => {
  const { messages, statuses } = parseWebhook(payload);
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[0], {
    phoneNumberId: "1234567890",
    id: "wamid.A",
    from: "447700900123",
    name: "Sam Customer",
    type: "text",
    text: "Do you have a table for 4 tonight?",
    at: new Date(1781172000 * 1000).toISOString(),
  });
  assert.equal(messages[1].text, "[photo] This one");
  assert.equal(statuses.length, 2);
  assert.deepEqual(statuses[0], { phoneNumberId: "1234567890", id: "wamid.OUT1", status: "delivered", recipient: "447700900123", error: null });
  assert.match(statuses[1].error ?? "", /24 hours/);
  // Anything that isn't a WhatsApp business account payload is ignored, never thrown on
  assert.deepEqual(parseWebhook({ object: "page", entry: [] }), { messages: [], statuses: [] });
  assert.deepEqual(parseWebhook(null), { messages: [], statuses: [] });
  assert.deepEqual(parseWebhook({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ id: 5 }] } }] }] }), {
    messages: [],
    statuses: [],
  });
});

test("every kind of incoming message becomes readable text", () => {
  assert.equal(inboundText({ type: "text", text: { body: "Hi" } }), "Hi");
  assert.equal(inboundText({ type: "button", button: { text: "Yes please" } }), "Yes please");
  assert.equal(inboundText({ type: "interactive", interactive: { type: "button_reply", button_reply: { title: "Book" } } }), "Book");
  assert.equal(inboundText({ type: "interactive", interactive: { type: "list_reply", list_reply: { title: "Friday", description: "6pm" } } }), "Friday (6pm)");
  assert.equal(inboundText({ type: "document", document: { filename: "menu.pdf" } }), "[document] menu.pdf");
  assert.equal(inboundText({ type: "audio", audio: {} }), "[voice message]");
  assert.equal(inboundText({ type: "location", location: { latitude: 51.5, longitude: -0.12, name: "Office" } }), "[location] Office (51.5, -0.12)");
  assert.equal(inboundText({ type: "reaction", reaction: { emoji: "👍" } }), "[reacted 👍]");
  assert.equal(inboundText({ type: "sticker", sticker: {} }), "[sticker]");
  assert.equal(inboundText({ type: "unsupported" }), "[a kind of message Baba can't show]");
  // Very long text is kept to a sensible size
  assert.equal(inboundText({ type: "text", text: { body: "x".repeat(9000) } }).length, 4096);
});

const orderUpdate: WhatsAppTemplate = {
  name: "order_update",
  language: "en_GB",
  status: "APPROVED",
  category: "UTILITY",
  components: [
    { type: "HEADER", format: "TEXT", text: "Your order" },
    { type: "BODY", text: "Hi {{1}}, your order {{2}} is ready to collect." },
    { type: "FOOTER", text: "Reply STOP to opt out" },
  ],
};

test("templates: values fill {{1}}, {{2}}… and the count must match", () => {
  assert.equal(renderTemplate(orderUpdate, ["Sam", "#1042"]), "Your order\n\nHi Sam, your order #1042 is ready to collect.\n\nReply STOP to opt out");
  assert.throws(() => renderTemplate(orderUpdate, ["Sam"]), (e: unknown) => e instanceof WhatsAppError && /needs 2 values/.test(e.message));
  assert.throws(() => renderTemplate(orderUpdate, ["Sam", "#1042", "extra"]), /needs 2 values/);
  // WhatsApp refuses new lines, tabs and long runs of spaces in a value
  assert.throws(() => renderTemplate(orderUpdate, ["Sam\nSmith", "#1"]), /new lines/);
  assert.equal(templateProblem(orderUpdate), null);
  assert.match(templateProblem({ ...orderUpdate, status: "PENDING" }) ?? "", /isn't approved/);
  assert.match(templateProblem({ ...orderUpdate, components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Hi" }] }) ?? "", /photo, video or document/);
  assert.match(templateProblem({ ...orderUpdate, components: [{ type: "HEADER", format: "TEXT", text: "Hi {{1}}" }, { type: "BODY", text: "Hi" }] }) ?? "", /heading/);
  assert.match(
    templateProblem({ ...orderUpdate, components: [{ type: "BODY", text: "Hi" }, { type: "BUTTONS", buttons: [{ type: "URL", text: "Track", url: "https://x.test/{{1}}" }] }] }) ?? "",
    /link button/,
  );
});

test("the approval shows exactly who gets what", () => {
  assert.equal(
    whatsappApprovalSummary("whatsapp_send", { to: "+44 7700 900123", text: "Yes, 7pm works. See you then!" }),
    'Send a WhatsApp message to +447700900123: "Yes, 7pm works. See you then!"',
  );
  assert.equal(
    whatsappApprovalSummary("whatsapp_send_template", { to: "447700900123", template: "order_update", values: ["Sam", "#1042"] }),
    'Send the WhatsApp template "order_update" to +447700900123 with the values: "Sam", "#1042"',
  );
  assert.equal(
    whatsappApprovalSummary("whatsapp_send_template", { to: "447700900123", template: "order_update" }, "Hi Sam, your order #1042 is ready."),
    'Send the WhatsApp template "order_update" to +447700900123: "Hi Sam, your order #1042 is ready."',
  );
});

test("failed deliveries are explained in plain words", () => {
  assert.match(statusErrorText(131047, "Re-engagement message"), /more than 24 hours[\s\S]*template/);
  assert.match(statusErrorText(131026, "Message undeliverable"), /isn't on WhatsApp|couldn't be delivered/);
  assert.match(statusErrorText(131030, "Recipient phone number not in allowed list"), /test number|allowed list/);
  assert.match(statusErrorText(999, "Something odd"), /Something odd \(error 999\)/);
});

// ---- Talking to Meta (a fake) ----

type Call = { method: string; url: string; auth: string | null; body: unknown };
function fakeMeta(answers: Record<string, { status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetchFake: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ method: init?.method ?? "GET", url, auth: new Headers(init?.headers).get("Authorization"), body: init?.body ? JSON.parse(String(init.body)) : null });
    const { pathname } = new URL(url);
    const answer = answers[`${init?.method ?? "GET"} ${pathname}`];
    if (!answer) return new Response(JSON.stringify({ error: { message: `unexpected ${pathname}` } }), { status: 500 });
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "Content-Type": "application/json" } });
  };
  return { calls, fetch: fetchFake };
}

test("sends a text message with the business's key and returns WhatsApp's message id", async () => {
  const meta = fakeMeta({ "POST /v24.0/1234567890/messages": { body: { messaging_product: "whatsapp", contacts: [{ wa_id: "447700900123" }], messages: [{ id: "wamid.NEW" }] } } });
  const api = createWhatsAppApi("system-user-token", { fetch: meta.fetch });
  assert.equal(await api.sendText("1234567890", "447700900123", "Hello!"), "wamid.NEW");
  assert.equal(meta.calls[0].auth, "Bearer system-user-token");
  assert.deepEqual(meta.calls[0].body, { messaging_product: "whatsapp", recipient_type: "individual", to: "447700900123", type: "text", text: { preview_url: true, body: "Hello!" } });
});

test("sends a template with its values", async () => {
  const meta = fakeMeta({ "POST /v24.0/1234567890/messages": { body: { messages: [{ id: "wamid.T" }] } } });
  const api = createWhatsAppApi("tok", { fetch: meta.fetch });
  assert.equal(await api.sendTemplate("1234567890", "447700900123", { name: "order_update", language: "en_GB", values: ["Sam", "#1042"] }), "wamid.T");
  assert.deepEqual(meta.calls[0].body, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "447700900123",
    type: "template",
    template: { name: "order_update", language: { code: "en_GB" }, components: [{ type: "body", parameters: [{ type: "text", text: "Sam" }, { type: "text", text: "#1042" }] }] },
  });
});

test("reads the number, its account's numbers, templates, and subscribes the app", async () => {
  const meta = fakeMeta({
    "GET /v24.0/1234567890": { body: { id: "1234567890", display_phone_number: "+1 555-000-1111", verified_name: "Sam's Bakery", quality_rating: "GREEN" } },
    "GET /v24.0/9876543210/phone_numbers": { body: { data: [{ id: "1234567890", display_phone_number: "+1 555-000-1111" }] } },
    "GET /v24.0/9876543210/message_templates": { body: { data: [orderUpdate] } },
    "POST /v24.0/9876543210/subscribed_apps": { body: { success: true } },
  });
  const api = createWhatsAppApi("tok", { fetch: meta.fetch });
  assert.deepEqual(await api.phoneNumber("1234567890"), { id: "1234567890", number: "+1 555-000-1111", name: "Sam's Bakery", quality: "GREEN" });
  assert.deepEqual(await api.accountNumbers("9876543210"), ["1234567890"]);
  assert.deepEqual(await api.templates("9876543210"), [orderUpdate]);
  await api.subscribe("9876543210");
  assert.deepEqual(
    meta.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`),
    ["GET /v24.0/1234567890", "GET /v24.0/9876543210/phone_numbers", "GET /v24.0/9876543210/message_templates", "POST /v24.0/9876543210/subscribed_apps"],
  );
});

test("Meta's errors come back in plain words", async () => {
  const fail = (code: number, message = "x", status = 400) => {
    const meta = fakeMeta({ "POST /v24.0/1/messages": { status, body: { error: { code, message } } } });
    return createWhatsAppApi("tok", { fetch: meta.fetch }).sendText("1", "447700900123", "Hi");
  };
  await assert.rejects(fail(190, "Error validating access token", 401), (e: unknown) => e instanceof WhatsAppError && /access token/.test(e.message) && /reconnect/i.test(e.message));
  await assert.rejects(fail(131047), /24 hours/);
  await assert.rejects(fail(130429), /too many messages/i);
  await assert.rejects(fail(131056), /too many messages/i);
  await assert.rejects(fail(132001, "Template name does not exist in the translation"), /template/);
  await assert.rejects(fail(100, "Invalid parameter"), /WhatsApp said: Invalid parameter/);
  const down: typeof fetch = async () => {
    throw new Error("offline");
  };
  await assert.rejects(createWhatsAppApi("tok", { fetch: down }).sendText("1", "447700900123", "Hi"), /Couldn't reach WhatsApp/);
});
