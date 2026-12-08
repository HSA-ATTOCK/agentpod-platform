import "server-only";
import type { AppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { decrypt, encrypt } from "./crypto";
import {
  compact,
  createHeyReachApi,
  describeSequence,
  HeyReachError,
  linkedInUrl,
  readLeads,
  TAG_COLORS,
  WEBHOOK_EVENTS,
  type CampaignSettings,
  type HeyReachApi,
  type Page,
} from "./heyreach-api";

/**
 * HeyReach connection (LinkedIn outreach). The workspace pastes a HeyReach API key into Baba's secure
 * box; it's encrypted in integration_credentials and only used by this server, never shown to the AI.
 *
 * Reading (campaigns, leads, lists, inbox, stats, webhooks) runs straight away. Everything that
 * sends something on LinkedIn or changes HeyReach (messages, campaigns, leads, lists, tags, webhooks)
 * waits for a person's approval every time: these steps act under the person's LinkedIn name, so they
 * are never offered as trusted actions.
 */

export const HEYREACH_PROVIDER = "heyreach";

export type HeyReachConfig = { accounts: number; connectedAt: string };

const apiBase = () => process.env.HEYREACH_API_URL || undefined;
const apiFor = (key: string): HeyReachApi => createHeyReachApi(key, { baseUrl: apiBase() });

export async function heyreachConnection(workspaceId: string) {
  const db = getSupabaseAdmin();
  const { data: row } = await db
    .from("integrations")
    .select("id, config, created_at")
    .eq("workspace_id", workspaceId)
    .eq("provider", HEYREACH_PROVIDER)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row) return null;
  const { data: cred } = await db.from("integration_credentials").select("secret_enc").eq("integration_id", row.id).maybeSingle();
  if (!cred) return null;
  return { id: row.id, config: row.config as unknown as HeyReachConfig, key: decrypt(cred.secret_enc) };
}

/** What the Integrations page shows (never the key). */
export async function heyreachSummary(workspaceId: string) {
  const conn = await heyreachConnection(workspaceId).catch(() => null);
  return conn ? { accounts: conn.config.accounts ?? 0, connectedAt: conn.config.connectedAt ?? null } : null;
}

/** A LinkedIn sender account's name, whatever shape HeyReach gives it in. */
export function accountName(a: Record<string, unknown>) {
  const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
  return [s("firstName"), s("lastName")].filter(Boolean).join(" ") || s("name") || s("fullName") || s("emailAddress") || s("email") || `account ${String(a.id ?? "?")}`;
}

export async function connectHeyReach(ctx: AppContext, rawKey: string) {
  const key = rawKey.trim();
  if (key.length < 10 || key.length > 500 || /\s/.test(key)) throw new Error("That doesn't look like a HeyReach API key. Copy the whole key from HeyReach → Settings → Integrations → Public API.");
  const api = apiFor(key);
  // Checks the key (a wrong one is refused here, before anything is saved)
  await api.checkKey();
  const accounts = await api.accounts({ limit: 100 }).catch(() => ({ totalCount: 0, items: [] }) as Page);
  const total = Number(accounts.totalCount ?? accounts.items?.length ?? 0);
  const config: HeyReachConfig = { accounts: total, connectedAt: new Date().toISOString() };
  const db = getSupabaseAdmin();
  await db.from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", HEYREACH_PROVIDER);
  const { data: row, error } = await db
    .from("integrations")
    .insert({ workspace_id: ctx.workspace.id, provider: HEYREACH_PROVIDER, label: "HeyReach", status: "connected", connected_by: ctx.user.id, config: config as unknown as Json })
    .select("id")
    .single();
  if (error || !row) {
    if (/quota|limit/i.test(error?.message ?? "")) throw new Error("Your plan's limit on connected tools is reached. Remove one on the Integrations page, or upgrade.");
    throw new Error(`Couldn't save the HeyReach connection: ${error?.message ?? "unknown error"}`);
  }
  const { error: credError } = await db
    .from("integration_credentials")
    .upsert({ integration_id: row.id, workspace_id: ctx.workspace.id, secret_enc: encrypt(key), updated_at: new Date().toISOString() });
  if (credError) {
    await db.from("integrations").delete().eq("id", row.id);
    throw new Error(`Couldn't save the HeyReach key: ${credError.message}`);
  }
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.heyreach_connected", targetType: "integration", targetId: row.id, details: { accounts: total } });
  return { accounts: (accounts.items ?? []).slice(0, 20).map((a) => accountName(a)), total };
}

export async function disconnectHeyReach(ctx: AppContext) {
  await getSupabaseAdmin().from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", HEYREACH_PROVIDER);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.heyreach_disconnected" });
}

// ---- Tools Baba calls (definitions in baba/heyreach-tools.mjs) ----

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const int = (input: Input, key: string) => {
  const n = Number(input[key]);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};
const ints = (input: Input, key: string) => {
  const raw = input[key];
  const list = Array.isArray(raw) ? raw : typeof raw === "string" || typeof raw === "number" ? String(raw).split(",") : [];
  return list.map((v) => Number(String(v).trim())).filter((n) => Number.isInteger(n) && n > 0);
};
const strs = (input: Input, key: string) => {
  const raw = input[key];
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  return list.map((v) => String(v).trim()).filter(Boolean);
};
const bool = (input: Input, key: string) => (typeof input[key] === "boolean" ? (input[key] as boolean) : undefined);
const fail = (text: string): Result => ({ text, isError: true });
const MAX = 30_000;
const cut = (t: string) => (t.length > MAX ? `${t.slice(0, MAX)}\n…[cut off: ask for fewer with limit, or the next page with offset]` : t);

/** Tools answered here (heyreach_connect is a card, shown by custom-tools.ts). */
export const HEYREACH_TOOL_NAMES = new Set(["heyreach_status", "heyreach_read", "heyreach_send_message", "heyreach_campaign_build", "heyreach_campaign_control", "heyreach_leads", "heyreach_manage"]);
/** Every change waits for approval, every time (never trusted: it acts under the person's LinkedIn name). */
export const HEYREACH_NEEDS_APPROVAL = new Set(["heyreach_send_message", "heyreach_campaign_build", "heyreach_campaign_control", "heyreach_leads", "heyreach_manage"]);
export const HEYREACH_CARD_TOOLS = new Set(["heyreach_connect"]);

const READ_WORDS: Record<string, string> = {
  accounts: "Listing your LinkedIn senders in HeyReach",
  account: "Reading a LinkedIn sender in HeyReach",
  campaigns: "Listing HeyReach campaigns",
  campaign: "Reading a HeyReach campaign",
  campaign_leads: "Reading a campaign's leads in HeyReach",
  lead: "Looking up a lead in HeyReach",
  inbox: "Reading the HeyReach inbox",
  conversation: "Reading a LinkedIn conversation in HeyReach",
  lists: "Listing HeyReach lists",
  list: "Reading a HeyReach list",
  list_leads: "Reading the leads in a HeyReach list",
  list_companies: "Reading the companies in a HeyReach list",
  stats: "Reading HeyReach stats",
  network: "Reading a sender's LinkedIn connections",
  is_connection: "Checking a LinkedIn connection",
  webhooks: "Listing HeyReach webhooks",
  webhook: "Reading a HeyReach webhook",
};

export const HEYREACH_LABELS: Record<string, string> = {
  heyreach_connect: "Asking you to connect HeyReach",
  heyreach_status: "Checking your HeyReach account",
  heyreach_read: "Reading from HeyReach",
  heyreach_send_message: "Sending a LinkedIn message (HeyReach)",
  heyreach_campaign_build: "Setting up a HeyReach campaign",
  heyreach_campaign_control: "Starting or pausing a HeyReach campaign",
  heyreach_leads: "Changing leads in HeyReach",
  heyreach_manage: "Changing HeyReach (lists, tags, inbox, webhooks)",
};

/** A step label with detail (the chat shows which read it is). */
export function heyreachLabel(name: string, input: Input) {
  if (name === "heyreach_read") return READ_WORDS[str(input, "what")] ?? HEYREACH_LABELS.heyreach_read;
  if (name === "heyreach_campaign_control") {
    const action = str(input, "action");
    return action === "pause" ? "Pausing a HeyReach campaign" : action === "resume" ? "Resuming a HeyReach campaign" : action === "start" ? "Starting a HeyReach campaign" : HEYREACH_LABELS[name];
  }
  return HEYREACH_LABELS[name];
}

const quote = (text: string, max = 1500) => `"${text.length > max ? `${text.slice(0, max)}…` : text}"`;

/** What the approval card says. Shown to the person before anything happens, so it spells out what goes out. */
export function heyreachApprovalSummary(name: string, input: Input): string {
  const campaign = int(input, "campaign_id");
  const list = int(input, "list_id");
  if (name === "heyreach_send_message") {
    return `Send this LinkedIn message from sender account ${int(input, "account_id") ?? "?"} in conversation ${str(input, "conversation_id") || "?"}${str(input, "subject") ? `, subject ${quote(str(input, "subject"), 200)}` : ""}: ${quote(str(input, "message"))}`;
  }
  if (name === "heyreach_campaign_control") {
    const action = str(input, "action");
    const what =
      action === "start"
        ? "Start HeyReach campaign %s: it begins sending connection requests and messages on LinkedIn from its sender accounts"
        : action === "resume"
          ? "Resume HeyReach campaign %s: it starts sending again on LinkedIn"
          : action === "pause"
            ? "Pause HeyReach campaign %s: it stops sending until resumed"
            : `${action || "Change"} HeyReach campaign %s`;
    return what.replace("%s", String(campaign ?? "?"));
  }
  if (name === "heyreach_campaign_build") {
    const parts: string[] = [];
    if (str(input, "name")) parts.push(`name ${quote(str(input, "name"), 60)}`);
    if (list) parts.push(`lead list ${list}`);
    if (int(input, "exclude_list_id")) parts.push(`never contact list ${int(input, "exclude_list_id")}`);
    const senders = ints(input, "account_ids");
    if (senders.length) parts.push(`senders ${senders.join(", ")}`);
    if (input.schedule && typeof input.schedule === "object") parts.push(`schedule ${JSON.stringify(input.schedule).slice(0, 300)}`);
    if (input.sequence !== undefined) {
      const { lines } = describeSequence(input.sequence);
      parts.push(`steps:\n${lines.slice(0, 25).join("\n")}${lines.length > 25 ? "\n…" : ""}`);
    }
    return campaign
      ? `Change HeyReach campaign ${campaign} (only works while it's a draft, scheduled or paused): ${parts.join("; ") || "nothing given"}`
      : `Create a HeyReach campaign as a DRAFT (nothing is sent until it's started, which asks you again): ${parts.join("; ")}`;
  }
  if (name === "heyreach_leads") {
    const action = str(input, "action");
    const leads = Array.isArray(input.leads) ? input.leads : [];
    const names = leads
      .slice(0, 8)
      .map((l) => {
        const r = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
        return [r.first_name, r.last_name].filter((v) => typeof v === "string" && v).join(" ") || String(r.profile_url ?? "?");
      })
      .join(", ");
    const more = leads.length > 8 ? ` and ${leads.length - 8} more` : "";
    if (action === "add_to_campaign") return `Add ${leads.length} lead${leads.length === 1 ? "" : "s"} to HeyReach campaign ${campaign ?? "?"} (${names}${more}). A running campaign starts contacting them on LinkedIn.`;
    if (action === "add_to_list") return `Add ${leads.length} lead${leads.length === 1 ? "" : "s"} to HeyReach list ${list ?? "?"} (${names}${more})`;
    if (action === "stop_in_campaign") return `Stop ${str(input, "profile_url") || str(input, "linkedin_id") || "a lead"} in HeyReach campaign ${campaign ?? "?"} (no more steps for them)`;
    if (action === "remove_from_list") {
      const who = [...strs(input, "profile_urls"), ...strs(input, "member_ids")];
      return `Remove ${who.length} lead${who.length === 1 ? "" : "s"} from HeyReach list ${list ?? "?"}: ${who.slice(0, 8).join(", ")}${who.length > 8 ? ` and ${who.length - 8} more` : ""}`;
    }
    return `Change leads in HeyReach (${action})`;
  }
  if (name === "heyreach_manage") {
    const action = str(input, "action");
    const who = str(input, "profile_url") || str(input, "linkedin_id") || "a lead";
    switch (action) {
      case "create_list":
        return `Create an empty HeyReach ${str(input, "list_type") === "COMPANY_LIST" ? "company" : "lead"} list ${quote(str(input, "name"), 80)}`;
      case "add_tags":
        return `Add tags ${strs(input, "tags").join(", ")} to ${who} in HeyReach`;
      case "replace_tags":
        return `Replace all of ${who}'s HeyReach tags with: ${strs(input, "tags").join(", ") || "(none)"}`;
      case "create_tags":
        return `Create HeyReach tags: ${(Array.isArray(input.new_tags) ? input.new_tags : []).map((t) => (t && typeof t === "object" ? String((t as Input).name ?? "") : "")).join(", ")}`;
      case "mark_seen":
        return `Mark HeyReach conversation ${str(input, "conversation_id")} as ${input.seen === false ? "unread" : "read"}`;
      case "create_webhook":
        return `Create a HeyReach webhook: send ${str(input, "event_type").toUpperCase()} events${ints(input, "campaign_ids").length ? ` from campaigns ${ints(input, "campaign_ids").join(", ")}` : " from all campaigns"} (with the lead's details) to ${str(input, "url")}`;
      case "update_webhook":
        return `Change HeyReach webhook ${int(input, "webhook_id") ?? "?"}${str(input, "url") ? `: send to ${str(input, "url")}` : ""}${str(input, "event_type") ? `, event ${str(input, "event_type").toUpperCase()}` : ""}${typeof input.active === "boolean" ? (input.active ? ", switch on" : ", switch off") : ""}`;
      case "delete_webhook":
        return `Delete HeyReach webhook ${int(input, "webhook_id") ?? "?"}`;
      default:
        return `Change HeyReach (${action})`;
    }
  }
  return name;
}

/**
 * Checks a change before the approval card is shown, so nobody is asked to approve something that
 * can't work (missing IDs, a sequence HeyReach would refuse, a webhook to a private address).
 * Returns what to fix, or null. runHeyReachTool checks again.
 */
export function heyreachPrecheck(name: string, input: Input): string | null {
  const action = str(input, "action");
  switch (name) {
    case "heyreach_send_message":
      if (!int(input, "account_id") || !str(input, "conversation_id")) return "Give account_id and conversation_id (both come with each conversation from heyreach_read what: \"inbox\"). HeyReach can only reply in an existing conversation; to reach someone new, add them to a campaign.";
      if (!str(input, "message")) return "Give the message text.";
      if (str(input, "message").length > 8000) return "That message is too long for LinkedIn (keep it under 8,000 characters).";
      return null;
    case "heyreach_campaign_control":
      if (!int(input, "campaign_id")) return "Give campaign_id (from heyreach_read what: \"campaigns\").";
      return ["start", "pause", "resume"].includes(action) ? null : 'action must be "start" (a draft), "pause" or "resume" (a paused, finished or failed campaign).';
    case "heyreach_campaign_build": {
      if (str(input, "name").length > 50) return "HeyReach campaign names are 1–50 characters.";
      if (input.sequence !== undefined && input.sequence !== null) {
        const { problems } = describeSequence(input.sequence);
        if (problems.length) return `The sequence needs fixing before it goes to HeyReach:\n- ${problems.slice(0, 8).join("\n- ")}`;
      }
      if (input.schedule !== undefined && (!input.schedule || typeof input.schedule !== "object" || Array.isArray(input.schedule))) return "schedule must be an object like { timeZoneId, dailyStartTime, dailyEndTime, enabledMonday… }.";
      if (!int(input, "campaign_id") && (!str(input, "name") || !int(input, "list_id") || !ints(input, "account_ids").length)) {
        return "To create a campaign give name, list_id (a lead list) and account_ids (the LinkedIn senders). Add sequence (the steps) and, if wanted, schedule.";
      }
      return null;
    }
    case "heyreach_leads":
      if (action === "add_to_campaign" || action === "add_to_list") {
        if (action === "add_to_campaign" ? !int(input, "campaign_id") : !int(input, "list_id")) return `Give ${action === "add_to_campaign" ? "campaign_id" : "list_id"}.`;
        const { leads, problems } = readLeads(input.leads);
        return leads.length ? null : problems.join("\n");
      }
      if (action === "stop_in_campaign") return !int(input, "campaign_id") ? "Give campaign_id." : !linkedInUrl(str(input, "profile_url")) && !str(input, "linkedin_id") ? "Give the lead's profile_url (or linkedin_id)." : null;
      if (action === "remove_from_list") {
        if (!int(input, "list_id")) return "Give list_id.";
        return strs(input, "profile_urls").map(linkedInUrl).some(Boolean) || strs(input, "member_ids").length ? null : "Give profile_urls (LinkedIn addresses) or member_ids of the leads to remove.";
      }
      return 'action must be "add_to_campaign", "add_to_list", "stop_in_campaign" or "remove_from_list".';
    case "heyreach_manage":
      switch (action) {
        case "create_list":
          return str(input, "name") ? null : "Give the list's name.";
        case "add_tags":
        case "replace_tags":
          if (!linkedInUrl(str(input, "profile_url")) && !str(input, "linkedin_id")) return "Give the lead's profile_url (or linkedin_id).";
          return action === "add_tags" && !strs(input, "tags").length ? "Give the tags to add." : null;
        case "create_tags":
          return Array.isArray(input.new_tags) && input.new_tags.some((t) => t && typeof t === "object" && String((t as Input).name ?? "").trim()) ? null : `Give new_tags: [{ name, color }] (colors: ${TAG_COLORS.join(", ")}).`;
        case "mark_seen":
          return int(input, "account_id") && str(input, "conversation_id") ? null : "Give account_id and conversation_id.";
        case "create_webhook":
        case "update_webhook": {
          if (str(input, "url") && !webhookUrl(str(input, "url"))) return "The webhook address must be a public https:// address.";
          const event = str(input, "event_type").toUpperCase();
          if (event && !WEBHOOK_EVENTS.includes(event)) return `event_type must be one of ${WEBHOOK_EVENTS.join(", ")}.`;
          if (action === "create_webhook") return str(input, "url") && event ? null : "Give url (https) and event_type.";
          return int(input, "webhook_id") ? null : 'Give webhook_id (from heyreach_read what: "webhooks").';
        }
        case "delete_webhook":
          return int(input, "webhook_id") ? null : "Give webhook_id.";
        default:
          return "action must be one of: create_list, add_tags, replace_tags, create_tags, mark_seen, create_webhook, update_webhook, delete_webhook.";
      }
    default:
      return null;
  }
}

const NOT_CONNECTED =
  "HeyReach isn't connected to this workspace yet. Call heyreach_connect: it shows a secure box in the chat for a HeyReach API key (made in HeyReach → Settings → Integrations → Public API). Then try again.";

export async function runHeyReachTool(name: string, input: Input, scope: { ctx: AppContext }): Promise<Result> {
  const { ctx } = scope;
  if (HEYREACH_NEEDS_APPROVAL.has(name) && ctx.workspace.role === "viewer") return fail("Viewers can't make changes in HeyReach. Ask an owner, admin or member.");
  const problem = heyreachPrecheck(name, input);
  if (problem) return fail(problem);
  const conn = await heyreachConnection(ctx.workspace.id);
  if (!conn) return fail(NOT_CONNECTED);
  const api = apiFor(conn.key);
  try {
    let result: Result;
    switch (name) {
      case "heyreach_status":
        return { text: await statusText(api), isError: false };
      case "heyreach_read":
        return await readTool(api, input);
      case "heyreach_send_message":
        result = await sendMessage(api, input);
        break;
      case "heyreach_campaign_build":
        result = await campaignBuild(api, input);
        break;
      case "heyreach_campaign_control":
        result = await campaignControl(api, input);
        break;
      case "heyreach_leads":
        result = await leadsTool(api, input);
        break;
      case "heyreach_manage":
        result = await manageTool(api, input);
        break;
      default:
        return fail(`Unknown tool "${name}".`);
    }
    if (!result.isError) {
      await audit({
        actorId: ctx.user.id,
        actorEmail: ctx.user.email,
        workspaceId: ctx.workspace.id,
        action: `integration.heyreach_${name.replace(/^heyreach_/, "")}`,
        targetType: "heyreach",
        targetId: String(input.campaign_id ?? input.list_id ?? input.conversation_id ?? input.webhook_id ?? ""),
        details: { action: str(input, "action") || null },
      });
    }
    return result;
  } catch (error) {
    if (error instanceof HeyReachError && error.status === 401) {
      return fail(`${error.message} (Call heyreach_connect with reconnect: true to show the secure box again.)`);
    }
    return fail(error instanceof Error ? error.message : "Something went wrong talking to HeyReach.");
  }
}

// ---- Reads ----

function pageText(title: string, data: Page | Record<string, unknown>, offset: number) {
  const page = data as Page;
  const items = Array.isArray(page.items) ? page.items : null;
  if (!items) return `${title}\n${JSON.stringify(compact(data))}`;
  const total = Number(page.totalCount ?? items.length);
  const next = offset + items.length < total ? `\nMore: ${total - offset - items.length} not shown. Ask again with offset ${offset + items.length}.` : "";
  return `${title}: ${items.length ? `${offset + 1}–${offset + items.length} of ${total}` : `none${total ? ` at offset ${offset}` : ""}`}\n${items.map((i) => JSON.stringify(compact(i))).join("\n")}${next}`;
}

async function statusText(api: HeyReachApi) {
  await api.checkKey();
  const [accounts, campaigns] = await Promise.all([api.accounts({ limit: 100 }), api.campaigns({ limit: 100 }).catch(() => null)]);
  const senders = (accounts.items ?? []).map((a) => {
    const flags = [a.isActive === false ? "inactive" : "", a.authIsValid === false ? "LinkedIn login needs fixing in HeyReach" : ""].filter(Boolean).join(", ");
    return `- ${accountName(a)} (account_id ${String(a.id ?? "?")})${flags ? ` — ${flags}` : ""}`;
  });
  const byStatus = new Map<string, number>();
  for (const c of campaigns?.items ?? []) byStatus.set(String(c.status ?? "UNKNOWN"), (byStatus.get(String(c.status ?? "UNKNOWN")) ?? 0) + 1);
  return [
    "Connected to HeyReach.",
    `LinkedIn sender accounts (${accounts.totalCount ?? senders.length}):\n${senders.join("\n") || "none yet (they're added in HeyReach itself, with the person's LinkedIn login)"}`,
    campaigns ? `Campaigns (${campaigns.totalCount ?? campaigns.items.length}): ${[...byStatus].map(([s, n]) => `${n} ${s}`).join(", ") || "none"}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function readTool(api: HeyReachApi, input: Input): Promise<Result> {
  const what = str(input, "what");
  const offset = Math.max(0, Math.floor(Number(input.offset ?? 0)) || 0);
  const limit = int(input, "limit");
  const out = (text: string): Result => ({ text: cut(text), isError: false });
  const need = (key: string, words: string) => fail(`For what: "${what}", give ${key} (${words}).`);
  switch (what) {
    case "accounts":
      return out(pageText("LinkedIn sender accounts", await api.accounts({ offset, limit, keyword: str(input, "keyword") }), offset));
    case "account": {
      const id = int(input, "account_id");
      return id ? out(`LinkedIn sender account ${id}:\n${JSON.stringify(compact(await api.account(id)))}`) : need("account_id", "from what: \"accounts\"");
    }
    case "campaigns":
      return out(pageText("Campaigns", await api.campaigns({ offset, limit, keyword: str(input, "keyword"), statuses: strs(input, "statuses").map((s) => s.toUpperCase()), accountIds: ints(input, "account_ids") }), offset));
    case "campaign": {
      const id = int(input, "campaign_id");
      if (!id) return need("campaign_id", "from what: \"campaigns\"");
      const [campaign, sequence] = await Promise.all([api.campaign(id), api.campaignSequence(id).catch((e: unknown) => ({ error: e instanceof Error ? e.message : "couldn't read" }))]);
      const steps = (sequence as { error?: string }).error ? null : describeSequence(sequence);
      return out(
        [
          `Campaign ${id}:\n${JSON.stringify(compact(campaign))}`,
          steps ? `Steps in plain words:\n${steps.lines.join("\n")}` : "",
          `Sequence (the exact shape heyreach_campaign_build takes, to copy or change):\n${JSON.stringify(compact(sequence))}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
    }
    case "campaign_leads": {
      const id = int(input, "campaign_id");
      if (!id) return need("campaign_id", "from what: \"campaigns\"");
      const timeFilter = str(input, "time_filter");
      return out(pageText(`Leads in campaign ${id}`, await api.campaignLeads({ campaignId: id, offset, limit, timeFrom: str(input, "time_from"), timeTo: str(input, "time_to"), timeFilter }), offset));
    }
    case "lead": {
      const profileUrl = linkedInUrl(str(input, "profile_url"));
      const linkedinId = str(input, "linkedin_id");
      const email = str(input, "email");
      if (!profileUrl && !linkedinId && !email) return need("profile_url, linkedin_id or email", "who to look up");
      const who = { profileUrl: profileUrl || undefined, linkedinId: linkedinId || undefined, email: email || undefined };
      const settle = <T>(p: Promise<T>) => p.then((v) => JSON.stringify(compact(v))).catch((e: unknown) => `(couldn't read: ${e instanceof Error ? e.message : "error"})`);
      const [details, tags, campaigns, lists] = await Promise.all([
        profileUrl ? settle(api.lead(profileUrl)) : Promise.resolve("(needs profile_url)"),
        profileUrl ? settle(api.leadTags(profileUrl)) : Promise.resolve("(needs profile_url)"),
        settle(api.campaignsForLead({ ...who, limit: 50 })),
        settle(api.listsForLead({ ...who, limit: 50 })),
      ]);
      return out(`Lead ${profileUrl || linkedinId || email}:\nDetails: ${details}\nTags: ${tags}\nCampaigns: ${campaigns}\nLists: ${lists}`);
    }
    case "inbox": {
      const filters: Record<string, unknown> = {};
      if (ints(input, "account_ids").length) filters.linkedInAccountIds = ints(input, "account_ids");
      if (ints(input, "campaign_ids").length) filters.campaignIds = ints(input, "campaign_ids");
      if (str(input, "search")) filters.searchString = str(input, "search");
      if (str(input, "linkedin_id")) filters.leadLinkedInId = str(input, "linkedin_id");
      if (linkedInUrl(str(input, "profile_url"))) filters.leadProfileUrl = linkedInUrl(str(input, "profile_url"));
      if (strs(input, "tags").length) filters.tags = strs(input, "tags");
      if (typeof input.seen === "boolean") filters.seen = input.seen;
      return out(pageText("Conversations", await api.conversations({ offset, limit, filters }), offset));
    }
    case "conversation": {
      const accountId = int(input, "account_id");
      const conversationId = str(input, "conversation_id");
      if (!accountId || !conversationId) return need("account_id and conversation_id", "both come with each conversation from what: \"inbox\"");
      return out(`Conversation ${conversationId} (sender account ${accountId}):\n${JSON.stringify(compact(await api.conversation(accountId, conversationId)))}`);
    }
    case "lists":
      return out(pageText("Lists", await api.lists({ offset, limit, keyword: str(input, "keyword"), listType: str(input, "list_type").toUpperCase() || undefined, campaignIds: ints(input, "campaign_ids") }), offset));
    case "list": {
      const id = int(input, "list_id");
      return id ? out(`List ${id}:\n${JSON.stringify(compact(await api.list(id)))}`) : need("list_id", "from what: \"lists\"");
    }
    case "list_leads": {
      const id = int(input, "list_id");
      if (!id) return need("list_id", "from what: \"lists\"");
      return out(
        pageText(
          `Leads in list ${id}`,
          await api.listLeads({ listId: id, offset, limit, keyword: str(input, "keyword") || undefined, leadProfileUrl: linkedInUrl(str(input, "profile_url")) || undefined, leadLinkedInId: str(input, "linkedin_id") || undefined, createdFrom: str(input, "time_from") || undefined, createdTo: str(input, "time_to") || undefined }),
          offset,
        ),
      );
    }
    case "list_companies": {
      const id = int(input, "list_id");
      if (!id) return need("list_id", "a company list, from what: \"lists\"");
      return out(pageText(`Companies in list ${id}`, await api.listCompanies({ listId: id, offset, limit, keyword: str(input, "keyword") }), offset));
    }
    case "stats": {
      const end = str(input, "end_date") || new Date().toISOString();
      const start = str(input, "start_date") || new Date(Date.parse(end) - 30 * 86_400_000).toISOString();
      if (Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) return fail("start_date and end_date must be dates like 2026-12-01.");
      const stats = await api.stats({ startDate: new Date(start).toISOString(), endDate: new Date(end).toISOString(), accountIds: ints(input, "account_ids"), campaignIds: ints(input, "campaign_ids") });
      return out(`HeyReach stats ${start.slice(0, 10)} to ${end.slice(0, 10)}${ints(input, "campaign_ids").length ? ` for campaigns ${ints(input, "campaign_ids").join(", ")}` : ""}:\n${JSON.stringify(compact(stats))}`);
    }
    case "network": {
      const id = int(input, "account_id");
      if (!id) return need("account_id", "the sender, from what: \"accounts\"");
      const pageNumber = int(input, "page") ?? 1;
      return out(`LinkedIn connections of sender ${id}, page ${pageNumber}:\n${JSON.stringify(compact(await api.network({ senderId: id, pageNumber, pageSize: limit })))}`);
    }
    case "is_connection": {
      const id = int(input, "account_id");
      const profileUrl = linkedInUrl(str(input, "profile_url"));
      if (!id || (!profileUrl && !str(input, "linkedin_id"))) return need("account_id and profile_url (or linkedin_id)", "the sender and the lead");
      const result = await api.isConnection({ senderAccountId: id, leadProfileUrl: profileUrl || undefined, leadLinkedInId: profileUrl ? undefined : str(input, "linkedin_id") });
      return out(`Is ${profileUrl || str(input, "linkedin_id")} a connection of sender ${id}? ${JSON.stringify(compact(result))}`);
    }
    case "webhooks":
      return out(pageText("Webhooks", await api.webhooks({ offset, limit }), offset));
    case "webhook": {
      const id = int(input, "webhook_id");
      return id ? out(`Webhook ${id}:\n${JSON.stringify(compact(await api.webhook(id)))}`) : need("webhook_id", "from what: \"webhooks\"");
    }
    default:
      return fail(`what must be one of: ${Object.keys(READ_WORDS).join(", ")}.`);
  }
}

// ---- Changes (each one approved by a person first) ----

async function sendMessage(api: HeyReachApi, input: Input): Promise<Result> {
  const accountId = int(input, "account_id");
  const conversationId = str(input, "conversation_id");
  const message = str(input, "message");
  if (!accountId || !conversationId) return fail("Give account_id and conversation_id (both come with each conversation from heyreach_read what: \"inbox\"). HeyReach can only reply in an existing conversation; to reach someone new, add them to a campaign.");
  if (!message) return fail("Give the message text.");
  if (message.length > 8000) return fail("That message is too long for LinkedIn (keep it under 8,000 characters).");
  await api.sendMessage({ message, conversationId, linkedInAccountId: accountId, ...(str(input, "subject") ? { subject: str(input, "subject") } : {}) });
  return { text: `Sent on LinkedIn (sender account ${accountId}, conversation ${conversationId}).`, isError: false };
}

async function campaignControl(api: HeyReachApi, input: Input): Promise<Result> {
  const id = int(input, "campaign_id");
  const action = str(input, "action");
  if (!id) return fail("Give campaign_id (from heyreach_read what: \"campaigns\").");
  if (action === "start") await api.startCampaign(id);
  else if (action === "pause") await api.pauseCampaign(id);
  else if (action === "resume") await api.resumeCampaign(id);
  else return fail('action must be "start" (a draft), "pause" or "resume" (a paused, finished or failed campaign).');
  const after = await api.campaign(id).catch(() => null);
  return { text: `Campaign ${id}: ${action === "start" ? "started" : action === "pause" ? "paused" : "resumed"}.${after?.status ? ` HeyReach now shows it as ${String(after.status)}.` : ""}`, isError: false };
}

function settingsFrom(input: Input): Partial<CampaignSettings> {
  return {
    name: str(input, "name") || undefined,
    linkedInUserListId: int(input, "list_id"),
    excludeListId: int(input, "exclude_list_id"),
    excludeContactedFromOtherCampaigns: bool(input, "exclude_in_other_campaigns"),
    excludeHasOtherAccConversations: bool(input, "exclude_with_other_conversations"),
    excludeContactedFromSenderInOtherCampaign: bool(input, "exclude_contacted_by_sender"),
  };
}

async function campaignBuild(api: HeyReachApi, input: Input): Promise<Result> {
  const campaignId = int(input, "campaign_id");
  const settings = settingsFrom(input);
  const senders = ints(input, "account_ids");
  const hasSequence = input.sequence !== undefined && input.sequence !== null;
  const schedule = input.schedule && typeof input.schedule === "object" && !Array.isArray(input.schedule) ? (input.schedule as Record<string, unknown>) : undefined;
  if (hasSequence) {
    const { problems } = describeSequence(input.sequence);
    if (problems.length) return fail(`The sequence needs fixing before it goes to HeyReach:\n- ${problems.slice(0, 8).join("\n- ")}`);
  }
  if (settings.name && settings.name.length > 50) return fail("HeyReach campaign names are 1–50 characters.");
  if (!campaignId) {
    if (!settings.name || !settings.linkedInUserListId || !senders.length) return fail("To create a campaign give name, list_id (a lead list) and account_ids (the LinkedIn senders). Add sequence (the steps) and, if wanted, schedule.");
    const created = await api.createCampaign({ ...(clean(settings) as CampaignSettings), linkedInAccountIds: senders, ...(schedule ? { schedule } : {}), ...(hasSequence ? { sequence: input.sequence } : {}) });
    const id = Number((created as Record<string, unknown>).campaignId ?? (created as Record<string, unknown>).id ?? 0) || null;
    return {
      text: `Created campaign${id ? ` ${id}` : ""} "${settings.name}" as a DRAFT. Nothing is sent yet.${hasSequence ? "" : " It has no steps yet: add them with heyreach_campaign_build (campaign_id + sequence)."} To start it, call heyreach_campaign_control action "start" (that asks the user again).`,
      isError: false,
    };
  }
  const done: string[] = [];
  const step = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
      done.push(what);
    } catch (error) {
      throw new Error(`${done.length ? `Done: ${done.join(", ")}. ` : ""}Not done: ${what}. ${error instanceof Error ? error.message : ""}`.trim());
    }
  };
  const exclusions = [settings.excludeListId, settings.excludeContactedFromOtherCampaigns, settings.excludeHasOtherAccConversations, settings.excludeContactedFromSenderInOtherCampaign];
  if (settings.name || settings.linkedInUserListId || exclusions.some((v) => v !== undefined)) {
    // UpdateSettings needs the name and list every time: keep the current ones when not changing them
    let name = settings.name;
    let list = settings.linkedInUserListId;
    if (!name || !list) {
      const current = await api.campaign(campaignId);
      name ||= typeof current.name === "string" ? current.name : undefined;
      list ||= Number(current.linkedInUserListId ?? current.listId ?? 0) || undefined;
    }
    if (!name || !list) return fail("Couldn't tell the campaign's current name or lead list: give both name and list_id.");
    const keep = { name, list };
    await step(`settings (name "${name}", list ${list})`, () => api.updateSettings({ ...(clean({ ...settings }) as CampaignSettings), name: keep.name, linkedInUserListId: keep.list, campaignId }));
  }
  if (senders.length) await step(`senders (${senders.join(", ")})`, () => api.updateAccounts(campaignId, senders));
  if (schedule) await step("schedule", () => api.updateSchedule(campaignId, schedule));
  if (hasSequence) await step("steps (sequence)", () => api.updateSequence(campaignId, input.sequence));
  if (!done.length) return fail("Nothing to change: give name/list_id/exclusions, account_ids, schedule and/or sequence.");
  return { text: `Campaign ${campaignId} updated: ${done.join(", ")}. A scheduled campaign goes back to draft after changes; start it again with heyreach_campaign_control.`, isError: false };
}

function clean<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const counts = (r: { addedLeadsCount?: number; updatedLeadsCount?: number; failedLeadsCount?: number } | null) =>
  r && typeof r === "object" && ("addedLeadsCount" in r || "failedLeadsCount" in r) ? ` HeyReach: ${r.addedLeadsCount ?? 0} added, ${r.updatedLeadsCount ?? 0} updated, ${r.failedLeadsCount ?? 0} failed.` : "";

async function leadsTool(api: HeyReachApi, input: Input): Promise<Result> {
  const action = str(input, "action");
  const campaignId = int(input, "campaign_id");
  const listId = int(input, "list_id");
  if (action === "add_to_campaign" || action === "add_to_list") {
    const { leads, problems } = readLeads(input.leads);
    if (!leads.length) return fail(problems.join("\n"));
    const note = problems.length ? `\nSkipped: ${problems.slice(0, 10).join(" ")}` : "";
    const batches: (typeof leads)[] = [];
    for (let i = 0; i < leads.length; i += 100) batches.push(leads.slice(i, i + 100));
    let added = 0;
    let updated = 0;
    let failed = 0;
    let sent = 0;
    for (const batch of batches) {
      try {
        const r =
          action === "add_to_campaign"
            ? await (campaignId
                ? api.addLeadsToCampaign({
                    campaignId,
                    accountLeadPairs: batch.map((lead) => ({ ...(int(input, "account_id") ? { linkedInAccountId: int(input, "account_id") } : {}), lead })),
                    ...(bool(input, "resume_paused") !== undefined ? { resumePausedCampaign: bool(input, "resume_paused") } : {}),
                    ...(bool(input, "resume_finished") !== undefined ? { resumeFinishedCampaign: bool(input, "resume_finished") } : {}),
                  })
                : Promise.reject(new Error("Give campaign_id.")))
            : await (listId ? api.addLeadsToList(listId, batch) : Promise.reject(new Error("Give list_id.")));
        added += Number(r?.addedLeadsCount ?? 0);
        updated += Number(r?.updatedLeadsCount ?? 0);
        failed += Number(r?.failedLeadsCount ?? 0);
        sent += batch.length;
      } catch (error) {
        const msg = error instanceof Error ? error.message : "error";
        return fail(sent ? `Added the first ${sent} of ${leads.length}, then HeyReach refused the rest: ${msg}` : msg);
      }
    }
    const where = action === "add_to_campaign" ? `campaign ${campaignId}` : `list ${listId}`;
    return { text: `Sent ${leads.length} lead${leads.length === 1 ? "" : "s"} to ${where}.${counts({ addedLeadsCount: added, updatedLeadsCount: updated, failedLeadsCount: failed })}${note}`, isError: false };
  }
  if (action === "stop_in_campaign") {
    if (!campaignId) return fail("Give campaign_id.");
    const leadUrl = linkedInUrl(str(input, "profile_url"));
    const leadMemberId = str(input, "linkedin_id");
    if (!leadUrl && !leadMemberId) return fail("Give the lead's profile_url (or linkedin_id).");
    await api.stopLeadInCampaign({ campaignId, ...(leadUrl ? { leadUrl } : { leadMemberId }) });
    return { text: `Stopped ${leadUrl || leadMemberId} in campaign ${campaignId}: no more steps for them.`, isError: false };
  }
  if (action === "remove_from_list") {
    if (!listId) return fail("Give list_id.");
    const urls = strs(input, "profile_urls").map(linkedInUrl).filter(Boolean);
    const ids = strs(input, "member_ids");
    if (!urls.length && !ids.length) return fail("Give profile_urls (LinkedIn addresses) or member_ids of the leads to remove.");
    if (urls.length) await api.deleteListLeadsByUrl(listId, urls);
    if (ids.length) await api.deleteListLeads(listId, ids);
    return { text: `Removed ${urls.length + ids.length} lead${urls.length + ids.length === 1 ? "" : "s"} from list ${listId}.`, isError: false };
  }
  return fail('action must be "add_to_campaign", "add_to_list", "stop_in_campaign" or "remove_from_list".');
}

/** Only public https addresses can receive HeyReach webhooks (lead details go there). */
export function webhookUrl(raw: string) {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" || url.username || url.password) return "";
    if (/^(localhost|.*\.local|.*\.internal|\d+\.\d+\.\d+\.\d+|\[.*\])$/i.test(url.hostname)) return "";
    return url.toString();
  } catch {
    return "";
  }
}

async function manageTool(api: HeyReachApi, input: Input): Promise<Result> {
  const action = str(input, "action");
  const leadUrl = linkedInUrl(str(input, "profile_url"));
  const leadId = str(input, "linkedin_id");
  switch (action) {
    case "create_list": {
      const name = str(input, "name");
      if (!name) return fail("Give the list's name.");
      const type = str(input, "list_type").toUpperCase() === "COMPANY_LIST" ? "COMPANY_LIST" : "USER_LIST";
      const list = await api.createList(name, type);
      return { text: `Created ${type === "COMPANY_LIST" ? "company" : "lead"} list "${name}"${list?.id ? ` (list_id ${String(list.id)})` : ""}.`, isError: false };
    }
    case "add_tags":
    case "replace_tags": {
      const tags = strs(input, "tags");
      if (!leadUrl && !leadId) return fail("Give the lead's profile_url (or linkedin_id).");
      if (!tags.length && action === "add_tags") return fail("Give the tags to add.");
      const body = { tags, ...(leadUrl ? { leadProfileUrl: leadUrl } : { leadLinkedInId: leadId }), createTagIfNotExisting: input.create_missing !== false };
      if (action === "add_tags") await api.addTags(body);
      else await api.replaceTags(body);
      return { text: `${action === "add_tags" ? "Added" : "Set"} tags ${tags.join(", ") || "(none)"} on ${leadUrl || leadId}.`, isError: false };
    }
    case "create_tags": {
      const raw = Array.isArray(input.new_tags) ? input.new_tags : [];
      const tags = raw
        .map((t) => (t && typeof t === "object" ? (t as Input) : {}))
        .map((t) => ({ displayName: String(t.name ?? "").trim().slice(0, 50), color: TAG_COLORS.find((c) => c.toLowerCase() === String(t.color ?? "").trim().toLowerCase()) ?? "Blue" }))
        .filter((t) => t.displayName);
      if (!tags.length) return fail(`Give new_tags: [{ name, color }] (colors: ${TAG_COLORS.join(", ")}).`);
      await api.createTags(tags);
      return { text: `Created tags: ${tags.map((t) => `${t.displayName} (${t.color})`).join(", ")}.`, isError: false };
    }
    case "mark_seen": {
      const accountId = int(input, "account_id");
      const conversationId = str(input, "conversation_id");
      if (!accountId || !conversationId) return fail("Give account_id and conversation_id.");
      await api.setSeen({ conversationId, linkedInAccountId: accountId, seen: input.seen !== false });
      return { text: `Conversation ${conversationId} marked as ${input.seen === false ? "unread" : "read"}.`, isError: false };
    }
    case "create_webhook":
    case "update_webhook": {
      const url = str(input, "url") ? webhookUrl(str(input, "url")) : "";
      if (str(input, "url") && !url) return fail("The webhook address must be a public https:// address.");
      const eventType = str(input, "event_type").toUpperCase();
      if (eventType && !WEBHOOK_EVENTS.includes(eventType)) return fail(`event_type must be one of ${WEBHOOK_EVENTS.join(", ")}.`);
      const campaignIds = ints(input, "campaign_ids");
      if (action === "create_webhook") {
        const name = str(input, "name") || `Baba ${eventType.toLowerCase()}`;
        if (!url || !eventType) return fail("Give url (https) and event_type.");
        await api.createWebhook({ webhookName: name.slice(0, 100), webhookUrl: url, eventType, ...(campaignIds.length ? { campaignIds } : {}) });
        return { text: `Created webhook "${name}": ${eventType} events go to ${url}.`, isError: false };
      }
      const id = int(input, "webhook_id");
      if (!id) return fail("Give webhook_id (from heyreach_read what: \"webhooks\").");
      const change = clean({ webhookName: str(input, "name") || undefined, webhookUrl: url || undefined, eventType: eventType || undefined, campaignIds: campaignIds.length ? campaignIds : undefined, isActive: bool(input, "active") });
      if (!Object.keys(change).length) return fail("Nothing to change: give name, url, event_type, campaign_ids or active.");
      await api.updateWebhook(id, change);
      return { text: `Webhook ${id} updated (${Object.keys(change).join(", ")}).`, isError: false };
    }
    case "delete_webhook": {
      const id = int(input, "webhook_id");
      if (!id) return fail("Give webhook_id.");
      await api.deleteWebhook(id);
      return { text: `Deleted webhook ${id}.`, isError: false };
    }
    default:
      return fail('action must be one of: create_list, add_tags, replace_tags, create_tags, mark_seen, create_webhook, update_webhook, delete_webhook.');
  }
}
