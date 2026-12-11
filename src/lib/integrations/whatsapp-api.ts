import { createHmac, timingSafeEqual } from "node:crypto";
import { META_GRAPH } from "./social-api";

/**
 * WhatsApp Business (Meta's Cloud API): each workspace connects its own business number with a
 * permanent access token from a Meta system user, saved encrypted and never shown to Claude.
 * Messages people send to the number arrive at Baba's webhook (signed by Meta with the app secret).
 * Sending always waits for the person's approval in the chat. WhatsApp only allows free text within
 * 24 hours of the customer's last message; after that, only a template Meta has approved.
 * No database or server code here, so it can be tested against a fake Meta.
 *
 * APIs used:
 *   GET  /{phone-number-id}?fields=display_phone_number,verified_name,quality_rating
 *   GET  /{waba-id}/phone_numbers, /{waba-id}/message_templates
 *   POST /{waba-id}/subscribed_apps (so this account's messages reach the app's webhook)
 *   POST /{phone-number-id}/messages (text or template)
 */

export const WHATSAPP_TOOL_NAMES = new Set(["whatsapp_conversations", "whatsapp_read", "whatsapp_templates", "whatsapp_send", "whatsapp_send_template"]);
/** Anything sent reaches a customer, so it waits for approval. Reading doesn't. */
export const WHATSAPP_NEEDS_APPROVAL = new Set(["whatsapp_send", "whatsapp_send_template"]);
/** whatsapp_connect is a card (shown by custom-tools.ts). */
export const WHATSAPP_CARD_TOOLS = new Set(["whatsapp_connect"]);
export const WHATSAPP_LABELS: Record<string, string> = {
  whatsapp_connect: "Asking you to connect WhatsApp",
  whatsapp_conversations: "Reading your WhatsApp chats",
  whatsapp_read: "Reading a WhatsApp conversation",
  whatsapp_templates: "Listing your WhatsApp templates",
  whatsapp_send: "Sending a WhatsApp message",
  whatsapp_send_template: "Sending a WhatsApp template message",
};

/** How long after a customer's last message free text is allowed. */
export const WINDOW_MS = 24 * 60 * 60_000;
export const MAX_TEXT = 4096;

/** A problem Claude can act on (shown as the tool's answer). */
export class WhatsAppError extends Error {}

export type WhatsAppTemplate = {
  name: string;
  language: string;
  status: string;
  category: string;
  components: { type: string; format?: string; text?: string; buttons?: { type: string; text?: string; url?: string }[] }[];
};
export type Inbound = { phoneNumberId: string; id: string; from: string; name: string | null; type: string; text: string; at: string };
export type StatusUpdate = { phoneNumberId: string; id: string; status: string; recipient: string; error: string | null };
export type WhatsAppDeps = { fetch?: typeof fetch };

type Input = Record<string, unknown>;
type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

// ---- Phone numbers ----

/** Digits only, with the country code (447700900123). A local number (07700…) can't be used. */
export function cleanNumber(raw: string) {
  let digits = String(raw ?? "").trim().replace(/[\s().-]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  else if (digits.startsWith("00")) digits = digits.slice(2);
  else if (digits.startsWith("0")) throw new WhatsAppError(`"${raw}" looks like a local number. WhatsApp needs it with the country code, e.g. +44 7700 900123.`);
  if (!/^\d{8,15}$/.test(digits)) throw new WhatsAppError(`"${raw}" isn't a phone number WhatsApp can use. Give it with the country code, e.g. +44 7700 900123.`);
  return digits;
}

export const formatNumber = (digits: string) => `+${digits}`;

const shownNumber = (raw: unknown) => {
  try {
    return formatNumber(cleanNumber(text(raw)));
  } catch {
    return text(raw) || "(no number)";
  }
};

// ---- The webhook ----

/** Meta signs every webhook with the app secret: X-Hub-Signature-256: sha256=<hex HMAC of the body>. */
export function verifySignature(raw: string, header: string | null, appSecret: string) {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header ?? "");
  if (!match || !appSecret) return false;
  const expected = createHmac("sha256", appSecret).update(raw, "utf8").digest();
  return timingSafeEqual(expected, Buffer.from(match[1], "hex"));
}

/** What a customer sent, as text (photos and other files are named, not downloaded). */
export function inboundText(message: Obj): string {
  const part = (key: string) => obj(message[key]);
  const caption = (key: string) => text(part(key).caption).trim();
  const tagged = (tag: string, rest: string) => (rest ? `${tag} ${rest}` : tag);
  let out: string;
  switch (text(message.type)) {
    case "text":
      out = text(part("text").body);
      break;
    case "button":
      out = text(part("button").text);
      break;
    case "interactive": {
      const i = part("interactive");
      const reply = obj(i.button_reply ?? i.list_reply ?? i.nfm_reply);
      const description = text(reply.description);
      out = `${text(reply.title) || text(reply.body) || "[a reply]"}${description ? ` (${description})` : ""}`;
      break;
    }
    case "image":
      out = tagged("[photo]", caption("image"));
      break;
    case "video":
      out = tagged("[video]", caption("video"));
      break;
    case "document":
      out = tagged("[document]", caption("document") || text(part("document").filename));
      break;
    case "audio":
      out = "[voice message]";
      break;
    case "sticker":
      out = "[sticker]";
      break;
    case "location": {
      const l = part("location");
      const place = [text(l.name), text(l.address)].filter(Boolean).join(", ");
      out = `[location] ${place ? `${place} ` : ""}(${String(l.latitude ?? "?")}, ${String(l.longitude ?? "?")})`;
      break;
    }
    case "reaction": {
      const emoji = text(part("reaction").emoji);
      out = emoji ? `[reacted ${emoji}]` : "[removed a reaction]";
      break;
    }
    case "contacts": {
      const names = list(message.contacts).map((c) => text(obj(obj(c).name).formatted_name)).filter(Boolean);
      out = tagged("[contact card]", names.join(", "));
      break;
    }
    case "order":
      out = "[an order from the catalogue]";
      break;
    case "system":
      out = tagged("[WhatsApp]", text(part("system").body));
      break;
    default:
      out = "[a kind of message Baba can't show]";
  }
  return clip(out || "[an empty message]", MAX_TEXT);
}

/** Incoming messages and delivery updates from a webhook body. Anything unexpected is skipped. */
export function parseWebhook(body: unknown): { messages: Inbound[]; statuses: StatusUpdate[] } {
  const messages: Inbound[] = [];
  const statuses: StatusUpdate[] = [];
  const root = obj(body);
  if (root.object !== "whatsapp_business_account") return { messages, statuses };
  for (const entry of list(root.entry)) {
    for (const change of list(obj(entry).changes)) {
      const c = obj(change);
      if (c.field !== "messages") continue;
      const value = obj(c.value);
      const phoneNumberId = text(obj(value.metadata).phone_number_id);
      const contacts = list(value.contacts).map(obj);
      for (const raw of list(value.messages)) {
        const m = obj(raw);
        const id = text(m.id);
        const from = text(m.from);
        if (!id || !/^\d{6,20}$/.test(from)) continue;
        const contact = contacts.find((x) => text(x.wa_id) === from) ?? contacts[0];
        const seconds = Number(m.timestamp);
        messages.push({
          phoneNumberId,
          id,
          from,
          name: text(obj(contact?.profile).name) || null,
          type: text(m.type) || "unknown",
          text: inboundText(m),
          at: new Date(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Date.now()).toISOString(),
        });
      }
      for (const raw of list(value.statuses)) {
        const s = obj(raw);
        const id = text(s.id);
        const status = text(s.status);
        if (!id || !status) continue;
        const error = obj(list(s.errors)[0]);
        statuses.push({
          phoneNumberId,
          id,
          status,
          recipient: text(s.recipient_id),
          error: status === "failed" ? statusErrorText(Number(error.code), text(error.title) || text(error.message) || "unknown error") : null,
        });
      }
    }
  }
  return { messages, statuses };
}

// ---- Errors ----

const RATE = "WhatsApp says too many messages were sent too quickly (to this person or overall). Wait a few minutes and try again.";
const KNOWN: Record<number, string> = {
  131047:
    "It's been more than 24 hours since they last wrote, so WhatsApp only allows a template message Meta has approved now (whatsapp_templates, then whatsapp_send_template). Nothing was sent.",
  131026: "It couldn't be delivered: the number may not be on WhatsApp, or they haven't accepted WhatsApp's latest terms.",
  131030:
    "That number isn't on the allowed list of the test number. While the business number is Meta's test number, add each recipient in Meta → WhatsApp → API Setup first (or connect the real number).",
  131049: "WhatsApp held this marketing message back, to keep people from getting too many. Try again another day.",
  131050: "They've asked not to get marketing messages from this business.",
  131051: "WhatsApp doesn't support that kind of message.",
  131042: "There's a payment problem on the WhatsApp Business Account. Check the payment method in Meta Business Suite → Billing.",
  131031: "WhatsApp has locked this business account. Check Meta Business Suite → WhatsApp Manager for the reason.",
  368: "WhatsApp has temporarily blocked this number from sending, for going against its policies. Check WhatsApp Manager for details.",
  133010: "The business number isn't registered with the Cloud API yet. Finish setting it up in Meta → WhatsApp → API Setup.",
  132000: "The template's values don't match what it needs (the number of values must match its {{1}}, {{2}}… places).",
  132012: "The template's values don't match what it needs (the number of values must match its {{1}}, {{2}}… places).",
  132001: "That template doesn't exist in that language, or isn't approved yet. Check whatsapp_templates for the exact name and language.",
  132007: "Meta refused the template's text for breaking its rules.",
  132015: "That template is paused because people reported or blocked it. Pick another, or edit it in WhatsApp Manager.",
  132016: "That template was turned off for low quality. Pick another, or make a new one in WhatsApp Manager.",
  130429: RATE,
  131056: RATE,
  80007: RATE,
};

/** Why a message that left Baba didn't arrive (from a webhook's "failed" update). */
export function statusErrorText(code: number, title: string) {
  return KNOWN[code] ?? `WhatsApp said: ${title}${Number.isFinite(code) ? ` (error ${code})` : ""}.`;
}

type GraphError = { error?: { message?: string; code?: number; error_user_msg?: string; error_data?: { details?: string } } };

function whatsappError(status: number, data: GraphError | null) {
  const e = data?.error ?? {};
  const message = e.message ?? "";
  if (e.code === 190 || status === 401) {
    return new WhatsAppError("WhatsApp didn't accept the access token (it may have been changed, expired or removed). Reconnect WhatsApp in Integrations with a new permanent token.");
  }
  if (e.code !== undefined && KNOWN[e.code]) return new WhatsAppError(KNOWN[e.code]);
  if (e.code === 10 || (e.code !== undefined && e.code >= 200 && e.code < 300) || /permission/i.test(message)) {
    return new WhatsAppError(
      `WhatsApp refused: the token is missing a permission (${clip(message, 200)}). The system user's token needs whatsapp_business_messaging and whatsapp_business_management, with this WhatsApp account assigned to it.`,
    );
  }
  if (e.code === 4 || e.code === 613 || status === 429) return new WhatsAppError(RATE);
  const details = e.error_data?.details && e.error_data.details !== message ? ` (${e.error_data.details})` : "";
  const said = clip(`${e.error_user_msg || message || `error ${status}`}${details}`, 300);
  return new WhatsAppError(`WhatsApp said: ${said}${/[.!?]$/.test(said) ? "" : "."}`);
}

// ---- Templates ----

const PLACE = /\{\{(\d+)\}\}/g;
const placesIn = (value: string) => {
  let most = 0;
  for (const m of value.match(PLACE) ?? []) most = Math.max(most, Number(m.slice(2, -2)));
  return most;
};
const part = (template: WhatsAppTemplate, type: string) => template.components.find((c) => c.type.toUpperCase() === type);

/** Why Baba can't send this template (null when it can). */
export function templateProblem(template: WhatsAppTemplate): string | null {
  const name = `The template "${template.name}"`;
  if (template.status.toUpperCase() !== "APPROVED") return `${name} isn't approved yet (status: ${template.status}), so it can't be sent.`;
  if (template.category.toUpperCase() === "AUTHENTICATION") return `${name} is a one-time-code template, which Baba doesn't send.`;
  const header = part(template, "HEADER");
  if (header) {
    const format = (header.format ?? "TEXT").toUpperCase();
    if (format === "LOCATION") return `${name} has a location heading, which Baba can't fill yet. Pick another, or send it from WhatsApp Manager.`;
    if (format !== "TEXT") return `${name} has a photo, video or document heading, which Baba can't fill yet. Pick another, or send it from WhatsApp Manager.`;
    if (/\{\{/.test(header.text ?? "")) return `${name} has a value in its heading, which Baba can't fill yet. Pick another, or send it from WhatsApp Manager.`;
  }
  const body = part(template, "BODY");
  if (!body?.text) return `${name} has no message text.`;
  if (/\{\{\s*[A-Za-z_]/.test(body.text)) return `${name} uses named values ({{name}}), which Baba can't fill yet. Pick one with numbered values ({{1}}).`;
  for (const button of part(template, "BUTTONS")?.buttons ?? []) {
    const type = button.type.toUpperCase();
    if (type === "URL" && /\{\{/.test(button.url ?? "")) return `${name} has a link button with a value in it, which Baba can't fill yet. Pick another, or send it from WhatsApp Manager.`;
    if (!["URL", "QUICK_REPLY", "PHONE_NUMBER"].includes(type)) return `${name} has a ${type.toLowerCase().replace(/_/g, " ")} button, which Baba can't send yet.`;
  }
  if (template.components.some((c) => !["HEADER", "BODY", "FOOTER", "BUTTONS"].includes(c.type.toUpperCase()))) return `${name} has parts Baba can't send yet (like a carousel).`;
  return null;
}

/** How many values a template needs ({{1}}… in its text). */
export const valuesNeeded = (template: WhatsAppTemplate) => placesIn(part(template, "BODY")?.text ?? "");

/** The message exactly as the customer will see it. */
export function renderTemplate(template: WhatsAppTemplate, values: string[]) {
  const needed = valuesNeeded(template);
  if (values.length !== needed) {
    throw new WhatsAppError(
      `The template "${template.name}" needs ${needed} value${needed === 1 ? "" : "s"}${needed ? ` (for ${Array.from({ length: needed }, (_, i) => `{{${i + 1}}}`).join(", ")}, in order)` : ""}; ${values.length} given.`,
    );
  }
  if (values.some((v) => /[\n\t]| {5,}/.test(v))) throw new WhatsAppError("Template values can't contain new lines, tabs or more than 4 spaces in a row (WhatsApp refuses them).");
  if (values.some((v) => !v.trim())) throw new WhatsAppError("Template values can't be empty.");
  const body = (part(template, "BODY")?.text ?? "").replace(PLACE, (_, n: string) => values[Number(n) - 1] ?? "");
  const buttons = (part(template, "BUTTONS")?.buttons ?? []).map((b) => b.text).filter(Boolean);
  return [part(template, "HEADER")?.text, body, part(template, "FOOTER")?.text, buttons.length ? `[Buttons: ${buttons.join(", ")}]` : ""].filter(Boolean).join("\n\n");
}

// ---- The approval ----

/** What the person approves. `rendered` is the template's text with the values in, when known. */
export function whatsappApprovalSummary(name: string, input: Input, rendered?: string) {
  const to = shownNumber(input.to);
  if (name === "whatsapp_send") return `Send a WhatsApp message to ${to}: "${text(input.text).trim()}"`;
  if (name === "whatsapp_send_template") {
    const language = text(input.language).trim();
    const template = `"${text(input.template).trim()}"${language ? ` (${language})` : ""}`;
    if (rendered) return `Send the WhatsApp template ${template} to ${to}: "${rendered}"`;
    const values = list(input.values).map((v) => `"${String(v)}"`);
    return `Send the WhatsApp template ${template} to ${to}${values.length ? ` with the values: ${values.join(", ")}` : ""}`;
  }
  return name;
}

// ---- Meta's API ----

export function createWhatsAppApi(token: string, deps: WhatsAppDeps = {}) {
  const doFetch = deps.fetch ?? fetch;

  async function graph<T>(method: "GET" | "POST", path: string, json?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(`${META_GRAPH}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(json ? { "Content-Type": "application/json" } : {}) },
        body: json ? JSON.stringify(json) : undefined,
      });
    } catch {
      throw new WhatsAppError("Couldn't reach WhatsApp. Try again in a moment.");
    }
    const data = (await response.json().catch(() => null)) as (T & GraphError) | null;
    if (!response.ok || !data || data.error) throw whatsappError(response.status, data);
    return data;
  }

  async function send(phoneNumberId: string, message: Obj) {
    const data = await graph<{ messages?: { id?: string }[] }>("POST", `/${phoneNumberId}/messages`, { messaging_product: "whatsapp", recipient_type: "individual", ...message });
    const id = data.messages?.[0]?.id;
    if (!id) throw new WhatsAppError("WhatsApp didn't confirm the message. Check the chat in WhatsApp before sending it again.");
    return id;
  }

  return {
    async phoneNumber(id: string) {
      const data = await graph<{ id?: string; display_phone_number?: string; verified_name?: string; quality_rating?: string }>(
        "GET",
        `/${id}?fields=display_phone_number,verified_name,quality_rating`,
      );
      return { id: data.id ?? id, number: data.display_phone_number ?? "", name: data.verified_name ?? "", quality: data.quality_rating ?? "" };
    },
    /** The ids of the numbers in a WhatsApp Business Account (to check a number belongs to it). */
    async accountNumbers(wabaId: string) {
      const data = await graph<{ data?: { id?: string }[] }>("GET", `/${wabaId}/phone_numbers?fields=id,display_phone_number&limit=100`);
      return (data.data ?? []).map((n) => n.id ?? "").filter(Boolean);
    },
    async templates(wabaId: string): Promise<WhatsAppTemplate[]> {
      const data = await graph<{ data?: Partial<WhatsAppTemplate>[] }>("GET", `/${wabaId}/message_templates?fields=name,language,status,category,components&limit=250`);
      return (data.data ?? [])
        .filter((t) => t.name)
        .map((t) => ({ name: t.name ?? "", language: t.language ?? "", status: t.status ?? "", category: t.category ?? "", components: Array.isArray(t.components) ? t.components : [] }));
    },
    /** Sends this account's messages to the app's webhook. */
    async subscribe(wabaId: string) {
      const data = await graph<{ success?: boolean }>("POST", `/${wabaId}/subscribed_apps`);
      if (data.success === false) throw new WhatsAppError("WhatsApp didn't let the app receive this account's messages. Check the token's permissions.");
    },
    sendText(phoneNumberId: string, to: string, body: string) {
      return send(phoneNumberId, { to, type: "text", text: { preview_url: true, body } });
    },
    sendTemplate(phoneNumberId: string, to: string, template: { name: string; language: string; values: string[] }) {
      return send(phoneNumberId, {
        to,
        type: "template",
        template: {
          name: template.name,
          language: { code: template.language },
          ...(template.values.length ? { components: [{ type: "body", parameters: template.values.map((v) => ({ type: "text", text: v })) }] } : {}),
        },
      });
    },
  };
}

export type WhatsAppApi = ReturnType<typeof createWhatsAppApi>;
