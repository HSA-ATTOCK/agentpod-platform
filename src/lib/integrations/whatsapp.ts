import "server-only";
import { randomBytes } from "node:crypto";
import { routes } from "@/config/routes";
import { serverOrigin } from "@/lib/origin";
import { audit, notifyInApp } from "@/lib/platform/account";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { decrypt, encrypt } from "./crypto";
import {
  MAX_TEXT,
  WINDOW_MS,
  WhatsAppError,
  cleanNumber,
  createWhatsAppApi,
  formatNumber,
  parseWebhook,
  renderTemplate,
  templateProblem,
  valuesNeeded,
  verifySignature,
  whatsappApprovalSummary,
  type Inbound,
  type StatusUpdate,
  type WhatsAppDeps,
  type WhatsAppTemplate,
} from "./whatsapp-api";

/**
 * WhatsApp Business on Baba's server (the calls themselves are in whatsapp-api.ts). A workspace
 * connects its own number in a secure box in the chat or on the Integrations page; the access token
 * and app secret are encrypted and only used here. Customers' messages arrive at
 * /api/whatsapp/webhook/<hook> (signed by Meta), are saved in whatsapp_messages, and the workspace's
 * owners and admins get a notification. Baba reads chats for anyone in the workspace; sending needs
 * the person's approval in the chat, and viewers can't send.
 */

export const WHATSAPP_PROVIDER = "whatsapp";

export type WhatsAppConfig = {
  phoneNumberId: string;
  wabaId: string;
  number: string;
  name: string;
  /** The random part of the webhook address (kept when reconnecting, so Meta's settings stay right). */
  hookId: string;
  /** Meta sends this back once when the webhook is set up. Not a key: it only answers that check. */
  verifyToken: string;
  connectedAt: string;
  webhookVerifiedAt?: string;
};

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
type Who = { user: { id: string; email: string }; workspace: { id: string; role: string } };
export type WhatsAppScope = { workspaceId: string; userId: string; role: string; now?: Date; deps?: WhatsAppDeps };
type Connection = { id: string; workspaceId: string; config: WhatsAppConfig; token: string; appSecret: string };

const HOOK = /^[A-Za-z0-9_-]{24}$/;
/** One notification per customer per half hour, however many messages they send. */
const QUIET_MS = 30 * 60_000;
const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3 };

const randomId = () => randomBytes(18).toString("base64url");
const webhookUrl = (hookId: string) => `${serverOrigin()}/api/whatsapp/webhook/${hookId}`;
const canManage = (role: string) => role === "owner" || role === "admin";
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const flat = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
const when = (iso: string) => `${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const person = (name: string | null | undefined, digits: string) => (name ? `${name} (${formatNumber(digits)})` : formatNumber(digits));

async function credentialsFor(row: { id: string; workspace_id: string; config: unknown }): Promise<Connection | null> {
  const { data: cred } = await getSupabaseAdmin().from("integration_credentials").select("secret_enc, access_token_enc").eq("integration_id", row.id).maybeSingle();
  if (!cred?.secret_enc || !cred.access_token_enc) return null;
  return { id: row.id, workspaceId: row.workspace_id, config: row.config as unknown as WhatsAppConfig, appSecret: decrypt(cred.secret_enc), token: decrypt(cred.access_token_enc) };
}

export async function whatsappConnection(workspaceId: string) {
  const { data: row } = await getSupabaseAdmin()
    .from("integrations")
    .select("id, workspace_id, config")
    .eq("workspace_id", workspaceId)
    .eq("provider", WHATSAPP_PROVIDER)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return row ? credentialsFor(row) : null;
}

async function connectionByHook(hookId: string) {
  const { data: row } = await getSupabaseAdmin()
    .from("integrations")
    .select("id, workspace_id, config")
    .eq("provider", WHATSAPP_PROVIDER)
    .eq("config->>hookId", hookId)
    .limit(1)
    .maybeSingle();
  return row ? credentialsFor(row) : null;
}

/** What the Integrations page shows (never the token or app secret). */
export async function whatsappSummary(workspaceId: string) {
  const conn = await whatsappConnection(workspaceId).catch(() => null);
  if (!conn) return null;
  const c = conn.config;
  return { number: c.number, name: c.name, webhookUrl: webhookUrl(c.hookId), verifyToken: c.verifyToken, verified: Boolean(c.webhookVerifiedAt), connectedAt: c.connectedAt ?? null };
}

export type WhatsAppConnectInput = { phoneNumberId: string; wabaId: string; token: string; appSecret: string };

export async function connectWhatsApp(who: Who, input: WhatsAppConnectInput, deps: WhatsAppDeps = {}) {
  if (!canManage(who.workspace.role)) throw new WhatsAppError("Only workspace owners and admins can connect WhatsApp.");
  const phoneNumberId = String(input.phoneNumberId ?? "").trim();
  const wabaId = String(input.wabaId ?? "").trim();
  const token = String(input.token ?? "").trim().replace(/^Bearer\s+/i, "");
  const appSecret = String(input.appSecret ?? "").trim();
  if (!/^\d{10,20}$/.test(phoneNumberId)) throw new WhatsAppError("The Phone number ID is the long number shown under your number in Meta → WhatsApp → API Setup (not the phone number itself).");
  if (!/^\d{10,20}$/.test(wabaId)) throw new WhatsAppError("The WhatsApp Business Account ID is the long number shown in Meta → WhatsApp → API Setup.");
  if (token.length < 20 || token.length > 2000 || /\s/.test(token)) throw new WhatsAppError("That doesn't look like a WhatsApp access token. Copy the whole permanent token you made for the system user in Meta Business Settings.");
  if (!/^[0-9a-f]{32}$/i.test(appSecret)) throw new WhatsAppError("The App secret is 32 letters and numbers, from Meta → your app → App settings → Basic (press Show).");

  // Checked with Meta before anything is saved: a wrong token or ID is refused here
  const api = createWhatsAppApi(token, deps);
  const number = await api.phoneNumber(phoneNumberId);
  const numbers = await api.accountNumbers(wabaId);
  if (!numbers.includes(phoneNumberId)) throw new WhatsAppError("That Phone number ID isn't in that WhatsApp Business Account. Check both IDs in Meta → WhatsApp → API Setup.");
  await api.subscribe(wabaId);

  const db = getSupabaseAdmin();
  const { data: old } = await db.from("integrations").select("config").eq("workspace_id", who.workspace.id).eq("provider", WHATSAPP_PROVIDER).limit(1).maybeSingle();
  const before = (old?.config ?? {}) as Partial<WhatsAppConfig>;
  const keep = before.hookId && HOOK.test(before.hookId) && before.verifyToken;
  const config: WhatsAppConfig = {
    phoneNumberId,
    wabaId,
    number: number.number || phoneNumberId,
    name: number.name,
    hookId: keep ? before.hookId! : randomId(),
    verifyToken: keep ? before.verifyToken! : randomId(),
    connectedAt: new Date().toISOString(),
    ...(keep && before.webhookVerifiedAt ? { webhookVerifiedAt: before.webhookVerifiedAt } : {}),
  };
  await db.from("integrations").delete().eq("workspace_id", who.workspace.id).eq("provider", WHATSAPP_PROVIDER);
  const label = config.name ? `${config.name} (${config.number})` : config.number;
  const { data: row, error } = await db
    .from("integrations")
    .insert({ workspace_id: who.workspace.id, provider: WHATSAPP_PROVIDER, label, status: "connected", connected_by: who.user.id, config: config as unknown as Json })
    .select("id")
    .single();
  if (error || !row) {
    if (/quota|limit/i.test(error?.message ?? "")) throw new WhatsAppError("Your plan's limit on connected tools is reached. Remove one on the Integrations page, or upgrade.");
    throw new WhatsAppError(`Couldn't save the WhatsApp connection: ${error?.message ?? "unknown error"}`);
  }
  const { error: credError } = await db.from("integration_credentials").upsert(
    {
      integration_id: row.id,
      workspace_id: who.workspace.id,
      secret_enc: encrypt(appSecret),
      access_token_enc: encrypt(token),
      access_token_expires_at: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "integration_id" },
  );
  if (credError) {
    await db.from("integrations").delete().eq("id", row.id);
    throw new WhatsAppError(`Couldn't save the WhatsApp keys: ${credError.message}`);
  }
  await audit({ actorId: who.user.id, actorEmail: who.user.email, workspaceId: who.workspace.id, action: "integration.whatsapp_connected", targetType: "integration", targetId: row.id, details: { number: config.number } });
  return { number: config.number, name: config.name, webhookUrl: webhookUrl(config.hookId), verifyToken: config.verifyToken, verified: Boolean(config.webhookVerifiedAt) };
}

export async function disconnectWhatsApp(who: Who) {
  if (!canManage(who.workspace.role)) throw new WhatsAppError("Only workspace owners and admins can disconnect WhatsApp.");
  await getSupabaseAdmin().from("integrations").delete().eq("workspace_id", who.workspace.id).eq("provider", WHATSAPP_PROVIDER);
  await audit({ actorId: who.user.id, actorEmail: who.user.email, workspaceId: who.workspace.id, action: "integration.whatsapp_disconnected" });
}

// ---- Meta's webhook ----

type Reply = { status: number; body: string };

/** GET: Meta checks the address once when the webhook is set up (hub.verify_token must match). */
export async function verifyWhatsAppWebhook(hookId: string, params: URLSearchParams): Promise<Reply> {
  if (!HOOK.test(hookId)) return { status: 404, body: "Unknown webhook." };
  const conn = await connectionByHook(hookId);
  if (!conn) return { status: 404, body: "Unknown webhook." };
  if (params.get("hub.mode") !== "subscribe" || params.get("hub.verify_token") !== conn.config.verifyToken) return { status: 403, body: "The verify token doesn't match." };
  if (!conn.config.webhookVerifiedAt) {
    await getSupabaseAdmin()
      .from("integrations")
      .update({ config: { ...conn.config, webhookVerifiedAt: new Date().toISOString() } as unknown as Json })
      .eq("id", conn.id);
  }
  return { status: 200, body: (params.get("hub.challenge") ?? "").slice(0, 200) };
}

/** POST: new messages and delivery updates. Anything without Meta's signature is refused. */
export async function handleWhatsAppWebhook(hookId: string, raw: string, signature: string | null): Promise<Reply> {
  if (!HOOK.test(hookId)) return { status: 404, body: "Unknown webhook." };
  const conn = await connectionByHook(hookId);
  if (!conn) return { status: 404, body: "Unknown webhook." };
  if (!verifySignature(raw, signature, conn.appSecret)) return { status: 401, body: "The signature doesn't match." };
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { status: 400, body: "Not JSON." };
  }
  const { messages, statuses } = parseWebhook(body);
  const ours = <T extends { phoneNumberId: string }>(items: T[]) => items.filter((i) => i.phoneNumberId === conn.config.phoneNumberId);
  try {
    for (const message of ours(messages)) await saveInbound(conn, message);
    for (const status of ours(statuses)) await applyStatus(conn, status);
  } catch (error) {
    // A 500 makes Meta send it again later; nothing is lost
    console.error("[whatsapp webhook]", error);
    return { status: 500, body: "Couldn't save it. Please try again." };
  }
  return { status: 200, body: "ok" };
}

async function saveInbound(conn: Connection, m: Inbound) {
  const db = getSupabaseAdmin();
  const { data: seen } = await db.from("whatsapp_messages").select("id").eq("workspace_id", conn.workspaceId).eq("wa_message_id", m.id).limit(1);
  if (seen?.length) return;
  const since = new Date(Date.parse(m.at) - QUIET_MS).toISOString();
  const { data: recent } = await db
    .from("whatsapp_messages")
    .select("id")
    .eq("workspace_id", conn.workspaceId)
    .eq("contact_wa_id", m.from)
    .eq("direction", "in")
    .gte("created_at", since)
    .lt("created_at", m.at)
    .limit(1);
  const { error } = await db.from("whatsapp_messages").insert({
    workspace_id: conn.workspaceId,
    integration_id: conn.id,
    wa_message_id: m.id,
    direction: "in",
    contact_wa_id: m.from,
    contact_name: m.name,
    type: m.type,
    body: m.text,
    status: "received",
    created_at: m.at,
  });
  if (error) {
    if (error.code === "23505") return; // the same message, saved by another server a moment ago
    throw new Error(error.message);
  }
  if (recent?.length) return;
  const { data: managers } = await db.from("workspace_members").select("user_id").eq("workspace_id", conn.workspaceId).in("role", ["owner", "admin"]);
  const who = person(m.name, m.from);
  await notifyInApp(
    (managers ?? []).map((x) => ({
      userId: x.user_id,
      workspaceId: conn.workspaceId,
      kind: "info" as const,
      title: `New WhatsApp message from ${m.name || formatNumber(m.from)}`,
      body: flat(m.text, 160),
      link: `${routes.ask}?prompt=${encodeURIComponent(`Show me the WhatsApp chat with ${who} and help me reply.`)}`,
    })),
  ).catch(() => {});
}

async function applyStatus(conn: Connection, s: StatusUpdate) {
  const db = getSupabaseAdmin();
  const { data: row } = await db
    .from("whatsapp_messages")
    .select("id, status, contact_wa_id, contact_name, sent_by")
    .eq("workspace_id", conn.workspaceId)
    .eq("wa_message_id", s.id)
    .eq("direction", "out")
    .limit(1)
    .maybeSingle();
  // Sent from somewhere else (WhatsApp Manager, another app): not Baba's to track
  if (!row) return;
  const now = new Date().toISOString();
  if (s.status === "failed") {
    if (row.status === "failed") return;
    const { error } = await db.from("whatsapp_messages").update({ status: "failed", error: s.error, updated_at: now }).eq("id", row.id);
    if (error) throw new Error(error.message);
    if (row.sent_by) {
      await notifyInApp([
        {
          userId: row.sent_by,
          workspaceId: conn.workspaceId,
          kind: "danger",
          title: "A WhatsApp message didn't arrive",
          body: `To ${person(row.contact_name, row.contact_wa_id)}: ${s.error ?? "WhatsApp didn't say why."}`,
          link: `${routes.ask}?prompt=${encodeURIComponent(`A WhatsApp message to ${person(row.contact_name, row.contact_wa_id)} didn't arrive. What can I do?`)}`,
        },
      ]).catch(() => {});
    }
    return;
  }
  const rank = STATUS_RANK[s.status];
  // Updates can arrive out of order: never go back (read stays read)
  if (!rank || row.status === "failed" || rank <= (STATUS_RANK[row.status] ?? 0)) return;
  const { error } = await db.from("whatsapp_messages").update({ status: s.status, updated_at: now }).eq("id", row.id);
  if (error) throw new Error(error.message);
}

// ---- Tools Baba calls ----

const NOT_CONNECTED =
  "WhatsApp isn't connected to this workspace yet. Call whatsapp_connect: it shows a secure box in the chat for the business number's details from Meta. Then try again.";

type MessageRow = { wa_message_id: string; direction: string; contact_wa_id: string; contact_name: string | null; body: string; status: string; error: string | null; created_at: string };

async function lastFromThem(workspaceId: string, contact: string) {
  const { data } = await getSupabaseAdmin()
    .from("whatsapp_messages")
    .select("contact_name, created_at")
    .eq("workspace_id", workspaceId)
    .eq("contact_wa_id", contact)
    .eq("direction", "in")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

/** A number, or a name someone has written from. */
async function findContact(workspaceId: string, raw: string): Promise<{ digits: string; name: string | null }> {
  if (/^[+\d\s().-]+$/.test(raw)) return { digits: cleanNumber(raw), name: null };
  const { data } = await getSupabaseAdmin().from("whatsapp_messages").select("contact_wa_id, contact_name").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(500);
  const wanted = raw.toLowerCase();
  const match = (data ?? []).find((m) => (m.contact_name ?? "").toLowerCase() === wanted) ?? (data ?? []).find((m) => (m.contact_name ?? "").toLowerCase().includes(wanted));
  if (!match) throw new WhatsAppError(`No WhatsApp chat with "${raw}". Give their number with the country code, or call whatsapp_conversations to see the chats.`);
  return { digits: match.contact_wa_id, name: match.contact_name };
}

async function conversations(conn: Connection, now: Date): Promise<Result> {
  const { data } = await getSupabaseAdmin()
    .from("whatsapp_messages")
    .select("wa_message_id, direction, contact_wa_id, contact_name, body, status, error, created_at")
    .eq("workspace_id", conn.workspaceId)
    .order("created_at", { ascending: false })
    .limit(500);
  const header = `WhatsApp: ${conn.config.name ? `${conn.config.name} (${conn.config.number})` : conn.config.number}`;
  const rows = (data ?? []) as MessageRow[];
  if (!rows.length) {
    return {
      text: `${header}\nNo messages yet.${conn.config.webhookVerifiedAt ? "" : " Messages from customers only arrive once the webhook is set up in Meta (Integrations → WhatsApp shows the address and verify token)."}`,
      isError: false,
    };
  }
  const chats = new Map<string, { name: string | null; last: MessageRow; lastIn: MessageRow | null }>();
  for (const row of rows) {
    const chat = chats.get(row.contact_wa_id) ?? { name: null, last: row, lastIn: null };
    chat.name = chat.name ?? row.contact_name;
    if (row.direction === "in" && !chat.lastIn) chat.lastIn = row;
    chats.set(row.contact_wa_id, chat);
  }
  const lines = [...chats.entries()].slice(0, 25).map(([digits, chat]) => {
    const from = chat.last.direction === "in" ? "them" : "you";
    const open = chat.lastIn && now.getTime() - Date.parse(chat.lastIn.created_at) < WINDOW_MS;
    const window = open
      ? `can reply freely until ${when(new Date(Date.parse(chat.lastIn!.created_at) + WINDOW_MS).toISOString())}`
      : "needs a template to write to them (more than 24 hours since they last wrote)";
    return `- ${person(chat.name, digits)}, last ${when(chat.last.created_at)} from ${from}: "${flat(chat.last.body, 120)}" (${window})`;
  });
  return { text: `${header}\nRecent chats (newest first):\n${lines.join("\n")}${chats.size > 25 ? `\n…and ${chats.size - 25} more.` : ""}`, isError: false };
}

async function readChat(conn: Connection, input: Input, now: Date): Promise<Result> {
  const contact = await findContact(conn.workspaceId, str(input, "contact"));
  const { data } = await getSupabaseAdmin()
    .from("whatsapp_messages")
    .select("wa_message_id, direction, contact_wa_id, contact_name, body, status, error, created_at")
    .eq("workspace_id", conn.workspaceId)
    .eq("contact_wa_id", contact.digits)
    .order("created_at", { ascending: false })
    .limit(40);
  const rows = ((data ?? []) as MessageRow[]).reverse();
  const name = rows.reduce<string | null>((found, r) => r.contact_name ?? found, contact.name);
  if (!rows.length) return { text: `No WhatsApp messages with ${person(name, contact.digits)} yet.`, isError: false };
  const lastIn = [...rows].reverse().find((r) => r.direction === "in");
  const open = lastIn && now.getTime() - Date.parse(lastIn.created_at) < WINDOW_MS;
  const lines = rows.map((r) =>
    r.direction === "in"
      ? `[${when(r.created_at)}] ${name ?? formatNumber(r.contact_wa_id)}: ${r.body}`
      : `[${when(r.created_at)}] You: ${r.body} (${r.status === "failed" ? `didn't arrive: ${r.error ?? "unknown reason"}` : r.status})`,
  );
  return {
    text: `WhatsApp chat with ${person(name, contact.digits)} (oldest first):\n${lines.join("\n")}\n\n${
      open
        ? `Free text is allowed until ${when(new Date(Date.parse(lastIn!.created_at) + WINDOW_MS).toISOString())} (24 hours after their last message).`
        : "It's been more than 24 hours since they last wrote: only an approved template can be sent (whatsapp_send_template)."
    }`,
    isError: false,
  };
}

function findTemplate(all: WhatsAppTemplate[], name: string, language: string): WhatsAppTemplate {
  const named = all.filter((t) => t.name === name && (!language || t.language === language));
  const approved = all.filter((t) => t.status.toUpperCase() === "APPROVED");
  const known = approved.map((t) => `${t.name} (${t.language})`).join(", ") || "none yet (make one in WhatsApp Manager → Message templates)";
  if (!named.length) throw new WhatsAppError(`There's no approved template called "${name}"${language ? ` in ${language}` : ""}. Approved templates: ${known}.`);
  const usable = named.filter((t) => t.status.toUpperCase() === "APPROVED");
  if (usable.length > 1) throw new WhatsAppError(`"${name}" exists in ${usable.map((t) => t.language).join(", ")}. Say which language.`);
  return usable[0] ?? named[0];
}

async function templatesText(conn: Connection, deps: WhatsAppDeps): Promise<Result> {
  const all = await createWhatsAppApi(conn.token, deps).templates(conn.config.wabaId);
  if (!all.length) return { text: "This WhatsApp account has no message templates yet. They're made (and approved by Meta) in WhatsApp Manager → Message templates.", isError: false };
  const lines = all.map((t) => {
    const problem = templateProblem(t);
    const head = `- ${t.name} (${t.language}, ${t.category.toLowerCase()})`;
    if (problem) return `${head}: can't be sent. ${problem}`;
    const needed = valuesNeeded(t);
    const body = t.components.find((c) => c.type.toUpperCase() === "BODY")?.text ?? "";
    return `${head}: ${needed ? `needs ${needed} value${needed === 1 ? "" : "s"}` : "no values needed"}. Text: "${flat(body, 500)}"`;
  });
  return { text: `WhatsApp templates (send with whatsapp_send_template; values go in order into {{1}}, {{2}}…):\n${lines.join("\n")}`, isError: false };
}

async function send(conn: Connection, scope: WhatsAppScope, input: Input): Promise<Result> {
  const now = scope.now ?? new Date();
  const to = cleanNumber(str(input, "to"));
  const text = str(input, "text");
  if (!text) return { text: "Give the message text.", isError: true };
  if (text.length > MAX_TEXT) return { text: `WhatsApp messages can be up to 4,096 characters; this one is ${text.length.toLocaleString("en-US")}. Shorten it or split it.`, isError: true };
  const last = await lastFromThem(conn.workspaceId, to);
  if (!last) {
    return {
      text: `${formatNumber(to)} hasn't written to the business's WhatsApp in the last 24 hours, so WhatsApp only allows a template message Meta has approved. Use whatsapp_templates, then whatsapp_send_template. Nothing was sent.`,
      isError: true,
    };
  }
  if (now.getTime() - Date.parse(last.created_at) >= WINDOW_MS) {
    return {
      text: `It's been more than 24 hours since ${person(last.contact_name, to)} last wrote (${when(last.created_at)}), so WhatsApp only allows a template message Meta has approved. Use whatsapp_templates, then whatsapp_send_template. Nothing was sent.`,
      isError: true,
    };
  }
  const id = await createWhatsAppApi(conn.token, scope.deps).sendText(conn.config.phoneNumberId, to, text);
  const saved = await record(conn, scope, { id, to, name: last.contact_name, type: "text", body: text, at: now });
  return { text: `Sent to ${person(last.contact_name, to)}. WhatsApp reports when it's delivered and read (whatsapp_read shows it).${saved}`, isError: false };
}

async function sendTemplate(conn: Connection, scope: WhatsAppScope, input: Input): Promise<Result> {
  const now = scope.now ?? new Date();
  const to = cleanNumber(str(input, "to"));
  const values = Array.isArray(input.values) ? input.values.map((v) => String(v).trim()) : [];
  const api = createWhatsAppApi(conn.token, scope.deps);
  const template = findTemplate(await api.templates(conn.config.wabaId), str(input, "template"), str(input, "language"));
  const problem = templateProblem(template);
  if (problem) return { text: problem, isError: true };
  const text = renderTemplate(template, values);
  const id = await api.sendTemplate(conn.config.phoneNumberId, to, { name: template.name, language: template.language, values });
  const last = await lastFromThem(conn.workspaceId, to);
  const saved = await record(conn, scope, { id, to, name: last?.contact_name ?? null, type: "template", body: text, at: now });
  return { text: `Sent the "${template.name}" template to ${person(last?.contact_name, to)}: "${text}"${saved}`, isError: false };
}

/** Keeps a copy of what was sent (and who approved it), for the chat history and delivery updates. */
async function record(conn: Connection, scope: WhatsAppScope, m: { id: string; to: string; name: string | null; type: string; body: string; at: Date }) {
  const { error } = await getSupabaseAdmin().from("whatsapp_messages").insert({
    workspace_id: conn.workspaceId,
    integration_id: conn.id,
    wa_message_id: m.id,
    direction: "out",
    contact_wa_id: m.to,
    contact_name: m.name,
    type: m.type,
    body: m.body,
    status: "sent",
    sent_by: scope.userId,
    created_at: m.at.toISOString(),
  });
  return error ? " (It was sent, but Baba couldn't keep a copy, so delivery updates won't show.)" : "";
}

export async function runWhatsAppTool(name: string, input: Input, scope: WhatsAppScope): Promise<Result> {
  const sending = name === "whatsapp_send" || name === "whatsapp_send_template";
  if (sending && scope.role === "viewer") return { text: "Viewers can't send WhatsApp messages. Ask an owner, admin or member.", isError: true };
  const conn = await whatsappConnection(scope.workspaceId);
  if (!conn) return { text: NOT_CONNECTED, isError: true };
  const now = scope.now ?? new Date();
  try {
    switch (name) {
      case "whatsapp_conversations":
        return await conversations(conn, now);
      case "whatsapp_read":
        return await readChat(conn, input, now);
      case "whatsapp_templates":
        return await templatesText(conn, scope.deps ?? {});
      case "whatsapp_send":
        return await send(conn, scope, input);
      case "whatsapp_send_template":
        return await sendTemplate(conn, scope, input);
      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  } catch (error) {
    if (error instanceof WhatsAppError) return { text: error.message, isError: true };
    throw error;
  }
}

/** The approval text. For a template, the message exactly as the customer will see it (when Meta answers). */
export async function whatsappApprovalText(name: string, input: Input, workspaceId: string, deps: WhatsAppDeps = {}) {
  if (name !== "whatsapp_send_template") return whatsappApprovalSummary(name, input);
  try {
    const conn = await whatsappConnection(workspaceId);
    if (!conn) return whatsappApprovalSummary(name, input);
    const template = findTemplate(await createWhatsAppApi(conn.token, deps).templates(conn.config.wabaId), str(input, "template"), str(input, "language"));
    const values = Array.isArray(input.values) ? input.values.map((v) => String(v).trim()) : [];
    return whatsappApprovalSummary(name, input, renderTemplate(template, values));
  } catch {
    return whatsappApprovalSummary(name, input);
  }
}
