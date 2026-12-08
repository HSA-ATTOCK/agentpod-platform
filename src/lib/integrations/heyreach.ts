import "server-only";
import type { AppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { decrypt, encrypt } from "./crypto";
import {
  compact,
  createHeyReachApi,
  createHeyReachOrgApi,
  describeSequence,
  HeyReachError,
  linkedInUrl,
  maskKeys,
  readLeads,
  SECRET_HEADER,
  TAG_COLORS,
  WEBHOOK_EVENTS,
  type BlockedLead,
  type CampaignSettings,
  type Header,
  type HeyReachApi,
  type HeyReachOrgApi,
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
/** The optional organisation (agency) key: a separate key that manages workspaces, users and senders across workspaces. */
export const HEYREACH_ORG_PROVIDER = "heyreach_org";

export type HeyReachConfig = { accounts: number; connectedAt: string };
export type HeyReachOrgConfig = { workspaces: number; connectedAt: string };

const apiBase = () => process.env.HEYREACH_API_URL || undefined;
const apiFor = (key: string): HeyReachApi => createHeyReachApi(key, { baseUrl: apiBase() });
const orgApiFor = (key: string): HeyReachOrgApi => createHeyReachOrgApi(key, { baseUrl: apiBase() });

async function connectionFor<T>(workspaceId: string, provider: string) {
  const db = getSupabaseAdmin();
  const { data: row } = await db
    .from("integrations")
    .select("id, config, created_at")
    .eq("workspace_id", workspaceId)
    .eq("provider", provider)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row) return null;
  const { data: cred } = await db.from("integration_credentials").select("secret_enc").eq("integration_id", row.id).maybeSingle();
  if (!cred) return null;
  return { id: row.id, config: row.config as unknown as T, key: decrypt(cred.secret_enc) };
}

export const heyreachConnection = (workspaceId: string) => connectionFor<HeyReachConfig>(workspaceId, HEYREACH_PROVIDER);
export const heyreachOrgConnection = (workspaceId: string) => connectionFor<HeyReachOrgConfig>(workspaceId, HEYREACH_ORG_PROVIDER);

/** What the Integrations page shows (never the key). */
export async function heyreachSummary(workspaceId: string) {
  const conn = await heyreachConnection(workspaceId).catch(() => null);
  return conn ? { accounts: conn.config.accounts ?? 0, connectedAt: conn.config.connectedAt ?? null } : null;
}

export async function heyreachOrgSummary(workspaceId: string) {
  const conn = await heyreachOrgConnection(workspaceId).catch(() => null);
  return conn ? { workspaces: conn.config.workspaces ?? 0, connectedAt: conn.config.connectedAt ?? null } : null;
}

/** Saves a checked key encrypted (replacing an older one of the same kind). */
async function saveKey(ctx: AppContext, provider: string, label: string, config: Record<string, unknown>, key: string) {
  const db = getSupabaseAdmin();
  await db.from("integrations").delete().eq("workspace_id", ctx.workspace.id).eq("provider", provider);
  const { data: row, error } = await db
    .from("integrations")
    .insert({ workspace_id: ctx.workspace.id, provider, label, status: "connected", connected_by: ctx.user.id, config: config as unknown as Json })
    .select("id")
    .single();
  if (error || !row) {
    if (/quota|limit/i.test(error?.message ?? "")) throw new Error("Your plan's limit on connected tools is reached. Remove one on the Integrations page, or upgrade.");
    throw new Error(`Couldn't save the ${label} connection: ${error?.message ?? "unknown error"}`);
  }
  const { error: credError } = await db
    .from("integration_credentials")
    .upsert({ integration_id: row.id, workspace_id: ctx.workspace.id, secret_enc: encrypt(key), updated_at: new Date().toISOString() });
  if (credError) {
    await db.from("integrations").delete().eq("id", row.id);
    throw new Error(`Couldn't save the ${label} key: ${credError.message}`);
  }
  return row.id;
}

const keyProblem = (key: string, where: string) =>
  key.length < 10 || key.length > 500 || /\s/.test(key) ? `That doesn't look like a HeyReach API key. Copy the whole key from ${where}.` : null;

/** A LinkedIn sender account's name, whatever shape HeyReach gives it in. */
export function accountName(a: Record<string, unknown>) {
  const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
  return [s("firstName"), s("lastName")].filter(Boolean).join(" ") || s("name") || s("fullName") || s("emailAddress") || s("email") || `account ${String(a.id ?? "?")}`;
}

export async function connectHeyReach(ctx: AppContext, rawKey: string) {
  const key = rawKey.trim();
  const problem = keyProblem(key, "HeyReach → Settings → Integrations → Public API");
  if (problem) throw new Error(problem);
  const api = apiFor(key);
  // Checks the key (a wrong one is refused here, before anything is saved)
  await api.checkKey();
  const accounts = await api.accounts({ limit: 100 }).catch(() => ({ totalCount: 0, items: [] }) as Page);
  const total = Number(accounts.totalCount ?? accounts.items?.length ?? 0);
  const config: HeyReachConfig = { accounts: total, connectedAt: new Date().toISOString() };
  const id = await saveKey(ctx, HEYREACH_PROVIDER, "HeyReach", config, key);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.heyreach_connected", targetType: "integration", targetId: id, details: { accounts: total } });
  return { accounts: (accounts.items ?? []).slice(0, 20).map((a) => accountName(a)), total };
}

/** The organisation (agency) key. Checked by listing the organisation's workspaces, which a normal workspace key can't do. */
export async function connectHeyReachOrg(ctx: AppContext, rawKey: string) {
  const key = rawKey.trim();
  const problem = keyProblem(key, "HeyReach (organisation settings → API key; only organisation admins see it)");
  if (problem) throw new Error(problem);
  let workspaces: Page;
  try {
    workspaces = await orgApiFor(key).workspaces({ limit: 100 });
  } catch (error) {
    if (error instanceof HeyReachError && (error.status === 401 || error.status === 403)) {
      throw new Error("HeyReach didn't accept this as an organisation key. It's a different key from the workspace API key: an organisation admin makes it in HeyReach's organisation (agency) settings.");
    }
    throw error;
  }
  const items = Array.isArray(workspaces.items) ? workspaces.items : [];
  const total = Number(workspaces.totalCount ?? items.length);
  const id = await saveKey(ctx, HEYREACH_ORG_PROVIDER, "HeyReach organisation", { workspaces: total, connectedAt: new Date().toISOString() } satisfies HeyReachOrgConfig, key);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.heyreach_org_connected", targetType: "integration", targetId: id, details: { workspaces: total } });
  return { workspaces: items.slice(0, 20).map((w) => String(w.workspaceName ?? w.name ?? `workspace ${String(w.id ?? "?")}`)), total };
}

export async function disconnectHeyReach(ctx: AppContext, org = false) {
  await getSupabaseAdmin()
    .from("integrations")
    .delete()
    .eq("workspace_id", ctx.workspace.id)
    .eq("provider", org ? HEYREACH_ORG_PROVIDER : HEYREACH_PROVIDER);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: org ? "integration.heyreach_org_disconnected" : "integration.heyreach_disconnected" });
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
const asObject = (raw: unknown): Record<string, unknown> => {
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A lead's custom fields: name → text; null or "" deletes the field. HeyReach's limits: 100 fields, names 128, values 2048. */
export function fieldsFrom(raw: unknown): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(asObject(raw)).slice(0, 100)) {
    const key = name.trim().slice(0, 128);
    if (!key) continue;
    out[key] = value === null || value === "" ? null : typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value).slice(0, 2048) : null;
  }
  return out;
}

/** A member's permissions: { viewCampaigns: true, … } (HeyReach decides which names exist). */
export function permissionsFrom(raw: unknown): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(asObject(raw))
      .filter(([k, v]) => /^[A-Za-z][A-Za-z0-9]{1,60}$/.test(k) && typeof v === "boolean")
      .slice(0, 60),
  ) as Record<string, boolean>;
}

/** People for the blacklist: each needs a profile_url, email, linkedin_id or name. At most 100. */
export function blockedPeople(raw: unknown): BlockedLead[] {
  return (Array.isArray(raw) ? raw : [])
    .map((item) => {
      const r = asObject(item);
      const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : "") || undefined;
      const email = s("email");
      return Object.fromEntries(
        Object.entries({ profileUrl: linkedInUrl(s("profile_url") ?? "") || undefined, email: email && EMAIL.test(email) ? email : undefined, linkedinId: s("linkedin_id"), fullName: s("name")?.slice(0, 200) }).filter(([, v]) => v),
      ) as BlockedLead;
    })
    .filter((p) => Object.keys(p).length)
    .slice(0, 100);
}

/** Companies for the blacklist: a LinkedIn company page (url), a name, or both. At most 100. */
export function blockedCompanies(raw: unknown): { url?: string; name?: string }[] {
  return (Array.isArray(raw) ? raw : [])
    .map((item) => {
      const r = asObject(item);
      const url = typeof r.url === "string" && /^https?:\/\/([a-z0-9-]+\.)*linkedin\.com\/(company|school|showcase)\/[^/\s]+/i.test(r.url.trim()) ? r.url.trim() : undefined;
      const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 200) : undefined;
      return Object.fromEntries(Object.entries({ url, name }).filter(([, v]) => v)) as { url?: string; name?: string };
    })
    .filter((c) => c.url || c.name)
    .slice(0, 100);
}

/**
 * Extra headers HeyReach sends with each webhook call. Secret-looking ones (Authorization, *token*,
 * *key*, …) are refused: a person adds those in HeyReach directly, so no secret passes through the chat.
 */
export function headersFrom(raw: unknown): { headers: Header[]; problem: string | null } {
  if (raw === undefined || raw === null) return { headers: [], problem: null };
  const list = Array.isArray(raw) ? raw : Object.entries(asObject(raw)).map(([name, value]) => ({ name, value }));
  const headers: Header[] = [];
  for (const item of list.slice(0, 20)) {
    const r = asObject(item);
    const name = typeof r.name === "string" ? r.name.trim() : "";
    const value = typeof r.value === "string" || typeof r.value === "number" ? String(r.value) : "";
    if (!/^[A-Za-z0-9-]{1,80}$/.test(name)) return { headers, problem: `"${name || "?"}" isn't a valid header name.` };
    if (SECRET_HEADER.test(name) || (/^[A-Za-z0-9_\-+/=.]{20,}$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value))) {
      return { headers, problem: `The header "${name}" looks like it carries a secret (by its name or its value). Baba never handles secrets in chat: ask the user to add it to the webhook in HeyReach themselves.` };
    }
    headers.push({ name, value: value.slice(0, 500) });
  }
  return { headers, problem: null };
}

const headerNames = (input: Input) => {
  const { headers } = headersFrom(input.custom_headers);
  return headers.length ? `, with headers ${headers.map((h) => `${h.name}: ${h.value}`).join(", ")}` : "";
};
const MAX = 30_000;
const cut = (t: string) => (t.length > MAX ? `${t.slice(0, MAX)}\n…[cut off: ask for fewer with limit, or the next page with offset]` : t);

/** Tools answered here (heyreach_connect is a card, shown by custom-tools.ts). */
export const HEYREACH_TOOL_NAMES = new Set([
  "heyreach_status",
  "heyreach_read",
  "heyreach_send_message",
  "heyreach_campaign_build",
  "heyreach_campaign_control",
  "heyreach_leads",
  "heyreach_manage",
  "heyreach_senders",
  "heyreach_org_read",
  "heyreach_org_manage",
]);
/** Every change waits for approval, every time (never trusted: it acts under the person's LinkedIn name). */
export const HEYREACH_NEEDS_APPROVAL = new Set(["heyreach_send_message", "heyreach_campaign_build", "heyreach_campaign_control", "heyreach_leads", "heyreach_manage", "heyreach_senders", "heyreach_org_manage"]);
export const HEYREACH_CARD_TOOLS = new Set(["heyreach_connect", "heyreach_org_connect"]);
/** Organisation-wide changes (workspaces, users, keys, moving senders): owners and admins only. */
const ORG_TOOLS = new Set(["heyreach_org_read", "heyreach_org_manage"]);
/** Same rule as canManage in data/context (not imported: that file pulls in Next's page code, which the tests can't load). */
const canManage = (role: string) => role === "owner" || role === "admin";
/** update_workspace: seats_limit 0 or null removes the cap. */
const removesSeatLimit = (input: Input) => input.seats_limit === null || Number(input.seats_limit) === 0;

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
  account_status: "Checking a LinkedIn sender's connection",
  proxy_countries: "Listing HeyReach proxy countries",
  campaign_sequence_full: "Reading a campaign's full message versions",
  stats_by_campaign: "Reading HeyReach stats per campaign",
  blacklist: "Reading the HeyReach blacklist (people)",
  blacklist_companies: "Reading the HeyReach blacklist (companies)",
  email_job: "Checking a HeyReach email lookup",
  voices: "Listing HeyReach voices",
  voice_usage: "Checking where a voice is used",
  sender_voice: "Reading a sender's voice",
  voice_clips: "Listing HeyReach voice clips",
  voice_clip: "Reading a HeyReach voice clip",
  elevenlabs: "Checking the ElevenLabs connection",
  elevenlabs_voices: "Listing ElevenLabs voices",
};

const ORG_READ_WORDS: Record<string, string> = {
  workspaces: "Listing your HeyReach workspaces",
  api_keys: "Listing a HeyReach workspace's API keys (hidden)",
  users: "Listing your HeyReach organisation's users",
  user: "Reading a HeyReach user",
  workspace_users: "Listing a HeyReach workspace's users",
  senders: "Listing LinkedIn senders across HeyReach workspaces",
};

export const HEYREACH_LABELS: Record<string, string> = {
  heyreach_connect: "Asking you to connect HeyReach",
  heyreach_org_connect: "Asking you to connect your HeyReach organisation",
  heyreach_status: "Checking your HeyReach account",
  heyreach_read: "Reading from HeyReach",
  heyreach_send_message: "Sending a LinkedIn message (HeyReach)",
  heyreach_campaign_build: "Setting up a HeyReach campaign",
  heyreach_campaign_control: "Starting or pausing a HeyReach campaign",
  heyreach_leads: "Changing leads in HeyReach",
  heyreach_manage: "Changing HeyReach (lists, tags, blacklist, inbox, webhooks)",
  heyreach_senders: "Changing a LinkedIn sender in HeyReach",
  heyreach_org_read: "Reading your HeyReach organisation",
  heyreach_org_manage: "Changing your HeyReach organisation",
};

/** A step label with detail (the chat shows which read it is). */
export function heyreachLabel(name: string, input: Input) {
  if (name === "heyreach_read") return READ_WORDS[str(input, "what")] ?? HEYREACH_LABELS.heyreach_read;
  if (name === "heyreach_org_read") return ORG_READ_WORDS[str(input, "what")] ?? HEYREACH_LABELS.heyreach_org_read;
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
    if (bool(input, "exclude_lead_blacklist") !== undefined) parts.push(`${bool(input, "exclude_lead_blacklist") ? "skip" : "don't skip"} blacklisted people`);
    if (bool(input, "exclude_company_blacklist") !== undefined) parts.push(`${bool(input, "exclude_company_blacklist") ? "skip" : "don't skip"} blacklisted companies`);
    const senders = ints(input, "account_ids");
    if (senders.length) parts.push(`${campaign ? "senders become exactly" : "senders"} ${senders.join(", ")}`);
    if (ints(input, "add_account_ids").length) parts.push(`add senders ${ints(input, "add_account_ids").join(", ")}`);
    if (ints(input, "remove_account_ids").length) parts.push(`remove senders ${ints(input, "remove_account_ids").join(", ")}`);
    if (!campaign && int(input, "template_campaign_id")) {
      return `Create a HeyReach campaign as a DRAFT, copying the steps and schedule of campaign ${int(input, "template_campaign_id")} (nothing is sent until it's started, which asks you again): ${parts.join("; ")}`;
    }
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
    const lead = str(input, "profile_url") || str(input, "linkedin_id") || "a lead";
    if (action === "update_custom_fields") {
      const fields = fieldsFrom(input.custom_fields);
      const shown = Object.entries(fields)
        .slice(0, 10)
        .map(([k, v]) => (v === null ? `delete ${k}` : `${k} = ${quote(v, 120)}`))
        .join(", ");
      return `Change custom fields of ${lead} in HeyReach ${campaign ? `campaign ${campaign}` : `list ${list ?? "?"}`}: ${shown || "(none given)"}. Campaign messages that use these fields will use the new values.`;
    }
    if (action === "find_email") return `Ask HeyReach to look up the email address of ${lead} (this can use HeyReach credits)`;
    return `Change leads in HeyReach (${action})`;
  }
  if (name === "heyreach_senders") {
    const account = int(input, "account_id") ?? "?";
    switch (str(input, "action")) {
      case "reconnect":
        return `Reconnect LinkedIn sender ${account} in HeyReach`;
      case "relogin_sales_navigator":
        return `Log LinkedIn sender ${account} into Sales Navigator again in HeyReach`;
      case "relogin_recruiter":
        return `Log LinkedIn sender ${account} into LinkedIn Recruiter again in HeyReach`;
      case "resync":
        return `Refresh LinkedIn sender ${account}'s profile details in HeyReach`;
      case "set_proxy":
        return `Move LinkedIn sender ${account} to a HeyReach proxy in ${str(input, "country_code").toUpperCase() || "?"} (LinkedIn sees the sender connecting from that country)`;
      case "set_inbox_sync":
        return `Change how HeyReach syncs LinkedIn sender ${account}'s inbox to ${str(input, "mode") || "?"}`;
      case "remove":
        return `REMOVE LinkedIn sender ${account} from HeyReach${input.force === true ? ", taking it off its running campaigns first" : ""}. Adding it back needs the person's LinkedIn login in HeyReach.`;
      default:
        return `Change LinkedIn sender ${account} in HeyReach`;
    }
  }
  if (name === "heyreach_org_manage") {
    const ws = int(input, "workspace_id") ?? "?";
    const emails = strs(input, "emails");
    const people = `${emails.slice(0, 10).join(", ")}${emails.length > 10 ? ` and ${emails.length - 10} more` : ""}`;
    switch (str(input, "action")) {
      case "create_workspace":
        return `Create a HeyReach workspace ${quote(str(input, "name"), 80)}${int(input, "seats_limit") ? ` with up to ${int(input, "seats_limit")} seats` : ""}`;
      case "update_workspace": {
        const seats = removesSeatLimit(input) ? ", remove its seat limit" : int(input, "seats_limit") ? `, seat limit ${int(input, "seats_limit")}` : "";
        return `Change HeyReach workspace ${ws}${str(input, "name") ? `: rename to ${quote(str(input, "name"), 80)}` : ""}${seats}`;
      }
      case "create_api_key":
        return `Create a new ${str(input, "key_type").toUpperCase() || "PUBLIC"} API key for HeyReach workspace ${ws}. Anyone holding it can use that workspace; Baba won't show it in the chat (copy it from HeyReach).`;
      case "invite_admins":
        return `Invite as HeyReach ORGANISATION ADMINS (full control of every workspace): ${people}. Invited by ${str(input, "inviter_email") || "?"}.`;
      case "invite_managers":
        return `Invite as HeyReach managers of workspace${ints(input, "workspace_ids").length === 1 ? "" : "s"} ${ints(input, "workspace_ids").join(", ") || "?"}: ${people}. Invited by ${str(input, "inviter_email") || "?"}.`;
      case "invite_members": {
        const perms = Object.entries(permissionsFrom(input.permissions))
          .filter(([, v]) => v)
          .map(([k]) => k)
          .join(", ");
        return `Invite as HeyReach members of workspace${ints(input, "workspace_ids").length === 1 ? "" : "s"} ${ints(input, "workspace_ids").join(", ") || "?"}: ${people}, allowed to: ${perms || "(nothing given)"}. Invited by ${str(input, "inviter_email") || "?"}.`;
      }
      case "delete_sender":
        return `DELETE LinkedIn sender ${int(input, "account_id") ?? "?"} from your HeyReach organisation${input.force === true ? ", taking it off its running campaigns first" : ""}`;
      case "move_sender":
        return `Move LinkedIn sender ${int(input, "account_id") ?? "?"} to HeyReach workspace ${ws}`;
      default:
        return `Change your HeyReach organisation (${str(input, "action")})`;
    }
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
      case "blacklist_people": {
        const people = blockedPeople(input.people);
        return `Blacklist ${people.length} ${people.length === 1 ? "person" : "people"} in HeyReach (no campaign will contact them): ${people
          .slice(0, 10)
          .map((p) => p.profileUrl ?? p.email ?? p.fullName ?? p.linkedinId)
          .join(", ")}${people.length > 10 ? ` and ${people.length - 10} more` : ""}`;
      }
      case "blacklist_companies": {
        const companies = blockedCompanies(input.companies);
        return `Blacklist ${companies.length} compan${companies.length === 1 ? "y" : "ies"} in HeyReach (no campaign will contact their people): ${companies
          .slice(0, 10)
          .map((c) => c.name ?? c.url)
          .join(", ")}${companies.length > 10 ? ` and ${companies.length - 10} more` : ""}`;
      }
      case "unblacklist_people":
      case "unblacklist_companies":
        return `Take ${ints(input, "entry_ids").length} ${action === "unblacklist_people" ? (ints(input, "entry_ids").length === 1 ? "person" : "people") : ints(input, "entry_ids").length === 1 ? "company" : "companies"} off the HeyReach blacklist (entries ${ints(input, "entry_ids").join(", ")}): campaigns may contact them again`;
      case "create_webhook":
        return `Create a HeyReach webhook: send ${str(input, "event_type").toUpperCase()} events${ints(input, "campaign_ids").length ? ` from campaigns ${ints(input, "campaign_ids").join(", ")}` : " from all campaigns"} (with the lead's details) to ${str(input, "url")}${headerNames(input)}`;
      case "update_webhook":
        return `Change HeyReach webhook ${int(input, "webhook_id") ?? "?"}${str(input, "url") ? `: send to ${str(input, "url")}` : ""}${str(input, "event_type") ? `, event ${str(input, "event_type").toUpperCase()}` : ""}${typeof input.active === "boolean" ? (input.active ? ", switch on" : ", switch off") : ""}${headerNames(input)}`;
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
      const campaignId = int(input, "campaign_id");
      if (!campaignId && (ints(input, "add_account_ids").length || ints(input, "remove_account_ids").length)) return "add_account_ids and remove_account_ids change an existing campaign: give its campaign_id.";
      if (!campaignId && int(input, "template_campaign_id") && (input.sequence !== undefined || input.schedule !== undefined)) {
        return "With template_campaign_id the steps and schedule are copied from that campaign. Leave out sequence and schedule, then change them afterwards with campaign_id.";
      }
      if (!campaignId && (!str(input, "name") || !int(input, "list_id") || !ints(input, "account_ids").length)) {
        return "To create a campaign give name, list_id (a lead list) and account_ids (the LinkedIn senders). Add sequence (the steps) and, if wanted, schedule — or template_campaign_id to copy another campaign's steps and schedule.";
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
      if (action === "update_custom_fields") {
        if (!!int(input, "campaign_id") === !!int(input, "list_id")) return "Give either campaign_id (the lead's fields in that campaign) or list_id (in that list), not both.";
        if (!linkedInUrl(str(input, "profile_url")) && !str(input, "linkedin_id")) return "Give the lead's profile_url (or linkedin_id).";
        return Object.keys(fieldsFrom(input.custom_fields)).length ? null : 'Give custom_fields, e.g. { "icebreaker": "Loved your talk" } (null deletes a field).';
      }
      if (action === "find_email") return linkedInUrl(str(input, "profile_url")) || str(input, "linkedin_id") ? null : "Give the lead's profile_url (or linkedin_id).";
      return 'action must be "add_to_campaign", "add_to_list", "stop_in_campaign", "remove_from_list", "update_custom_fields" or "find_email".';
    case "heyreach_senders": {
      if (!int(input, "account_id")) return 'Give account_id (the LinkedIn sender, from heyreach_read what: "accounts").';
      if (action === "set_proxy") return /^[A-Za-z]{2}$/.test(str(input, "country_code")) ? null : 'Give country_code, two letters like "US" (heyreach_read what: "proxy_countries" lists them).';
      if (action === "set_inbox_sync") return /^[A-Za-z_]{2,40}$/.test(str(input, "mode")) ? null : "Give mode, the inbox sync setting HeyReach uses (HeyReach answers with the allowed values if it's wrong).";
      return SENDER_ACTIONS.includes(action) ? null : `action must be one of: ${SENDER_ACTIONS.join(", ")}.`;
    }
    case "heyreach_org_manage":
      return orgPrecheck(action, input);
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
        case "blacklist_people":
          return blockedPeople(input.people).length ? null : "Give people: [{ profile_url, email, linkedin_id or name }] (1–100; each needs at least one).";
        case "blacklist_companies":
          return blockedCompanies(input.companies).length ? null : "Give companies: [{ url (their LinkedIn page, linkedin.com/company/…), name }] (1–100; each needs at least one).";
        case "unblacklist_people":
        case "unblacklist_companies":
          return ints(input, "entry_ids").length ? (ints(input, "entry_ids").length > 100 ? "At most 100 entries at a time." : null) : 'Give entry_ids (the blacklist entries\' ids, from heyreach_read what: "blacklist" or "blacklist_companies").';
        case "create_webhook":
        case "update_webhook": {
          if (str(input, "url") && !webhookUrl(str(input, "url"))) return "The webhook address must be a public https:// address.";
          const headers = headersFrom(input.custom_headers);
          if (headers.problem) return headers.problem;
          const event = str(input, "event_type").toUpperCase();
          if (event && !WEBHOOK_EVENTS.includes(event)) return `event_type must be one of ${WEBHOOK_EVENTS.join(", ")}.`;
          if (action === "create_webhook") return str(input, "url") && event ? null : "Give url (https) and event_type.";
          return int(input, "webhook_id") ? null : 'Give webhook_id (from heyreach_read what: "webhooks").';
        }
        case "delete_webhook":
          return int(input, "webhook_id") ? null : "Give webhook_id.";
        default:
          return `action must be one of: ${MANAGE_ACTIONS.join(", ")}.`;
      }
    default:
      return null;
  }
}

const MANAGE_ACTIONS = [
  "create_list",
  "add_tags",
  "replace_tags",
  "create_tags",
  "mark_seen",
  "blacklist_people",
  "blacklist_companies",
  "unblacklist_people",
  "unblacklist_companies",
  "create_webhook",
  "update_webhook",
  "delete_webhook",
];
const SENDER_ACTIONS = ["reconnect", "relogin_sales_navigator", "relogin_recruiter", "resync", "set_proxy", "set_inbox_sync", "remove"];
const ORG_ACTIONS = ["create_workspace", "update_workspace", "create_api_key", "invite_admins", "invite_managers", "invite_members", "delete_sender", "move_sender"];
export const API_KEY_TYPES = ["PUBLIC", "N8N", "MAKE", "ZAPIER", "MCP"];

function orgPrecheck(action: string, input: Input): string | null {
  const emails = strs(input, "emails");
  const invite = () => {
    if (!EMAIL.test(str(input, "inviter_email"))) return "Give inviter_email: the email of someone already in the HeyReach organisation (the invitation comes from them). Ask the user; don't guess.";
    if (!emails.length || emails.length > 50) return "Give emails: 1–50 email addresses to invite.";
    const bad = emails.filter((e) => !EMAIL.test(e));
    return bad.length ? `These aren't email addresses: ${bad.slice(0, 5).join(", ")}.` : null;
  };
  switch (action) {
    case "create_workspace":
      return str(input, "name") && str(input, "name").length <= 100 ? null : "Give the new workspace's name (up to 100 characters).";
    case "update_workspace":
      if (!int(input, "workspace_id")) return 'Give workspace_id (from heyreach_org_read what: "workspaces").';
      return str(input, "name") || int(input, "seats_limit") || removesSeatLimit(input) ? null : "Give name and/or seats_limit (a number, or 0 to remove the limit).";
    case "create_api_key":
      if (!int(input, "workspace_id")) return "Give workspace_id.";
      return !str(input, "key_type") || API_KEY_TYPES.includes(str(input, "key_type").toUpperCase()) ? null : `key_type must be one of ${API_KEY_TYPES.join(", ")}.`;
    case "invite_admins":
      return invite();
    case "invite_managers":
    case "invite_members": {
      const problem = invite();
      if (problem) return problem;
      if (!ints(input, "workspace_ids").length) return "Give workspace_ids: the workspaces they join.";
      if (action === "invite_members" && !Object.values(permissionsFrom(input.permissions)).some(Boolean)) {
        return 'Give permissions, e.g. { "viewCampaigns": true, "viewLeadLists": true, "viewLinkedInSenderInboxes": true }.';
      }
      return null;
    }
    case "delete_sender":
      return int(input, "account_id") ? null : 'Give account_id (from heyreach_org_read what: "senders").';
    case "move_sender":
      return int(input, "account_id") && int(input, "workspace_id") ? null : "Give account_id (the LinkedIn sender) and workspace_id (where it goes).";
    default:
      return `action must be one of: ${ORG_ACTIONS.join(", ")}.`;
  }
}

const NOT_CONNECTED =
  "HeyReach isn't connected to this workspace yet. Call heyreach_connect: it shows a secure box in the chat for a HeyReach API key (made in HeyReach → Settings → Integrations → Public API). Then try again.";

const ORG_NOT_CONNECTED =
  "HeyReach's organisation (agency) key isn't connected. It's a separate key from the workspace API key, made by an organisation admin in HeyReach. Call heyreach_org_connect: it shows a secure box for it. Then try again.";

export async function runHeyReachTool(name: string, input: Input, scope: { ctx: AppContext }): Promise<Result> {
  const { ctx } = scope;
  if (HEYREACH_NEEDS_APPROVAL.has(name) && ctx.workspace.role === "viewer") return fail("Viewers can't make changes in HeyReach. Ask an owner, admin or member.");
  if (ORG_TOOLS.has(name) && !canManage(ctx.workspace.role)) return fail("Only workspace owners and admins can use the HeyReach organisation tools (they manage every HeyReach workspace and its users).");
  const problem = heyreachPrecheck(name, input);
  if (problem) return fail(problem);
  const audited = async (result: Result) => {
    if (!result.isError) {
      await audit({
        actorId: ctx.user.id,
        actorEmail: ctx.user.email,
        workspaceId: ctx.workspace.id,
        action: `integration.heyreach_${name.replace(/^heyreach_/, "")}`,
        targetType: "heyreach",
        targetId: String(input.campaign_id ?? input.list_id ?? input.conversation_id ?? input.webhook_id ?? input.account_id ?? input.workspace_id ?? ""),
        details: { action: str(input, "action") || null },
      });
    }
    return result;
  };
  if (ORG_TOOLS.has(name)) {
    const org = await heyreachOrgConnection(ctx.workspace.id);
    if (!org) return fail(ORG_NOT_CONNECTED);
    try {
      const orgApi = orgApiFor(org.key);
      return name === "heyreach_org_read" ? await orgRead(orgApi, input) : await audited(await orgManage(orgApi, input));
    } catch (error) {
      if (error instanceof HeyReachError && error.status === 401) return fail("HeyReach didn't accept the organisation key any more. Call heyreach_org_connect with reconnect: true to show the secure box again.");
      return fail(error instanceof Error ? error.message : "Something went wrong talking to HeyReach.");
    }
  }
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
      case "heyreach_senders":
        result = await sendersTool(api, input);
        break;
      default:
        return fail(`Unknown tool "${name}".`);
    }
    return await audited(result);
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
      // Cursor paging (GetConversationsV3) when asked for, or for a time window: deep offsets fail on big inboxes
      if (str(input, "cursor") || str(input, "time_from") || str(input, "time_to")) {
        const r = await api.conversationsV3({ limit, cursor: str(input, "cursor") || undefined, from: str(input, "time_from") || undefined, to: str(input, "time_to") || undefined, filters });
        const items = Array.isArray(r.items) ? r.items : [];
        return out(
          `Conversations (${items.length}${str(input, "time_from") ? ` with a last message from ${str(input, "time_from")}` : ""}):\n${items.map((i) => JSON.stringify(compact(i))).join("\n")}${r.nextCursor ? `\nMore: ask again with cursor "${r.nextCursor}".` : ""}`,
        );
      }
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
      const range = dates(input);
      if (!range) return fail("start_date and end_date must be dates like 2026-12-01.");
      const stats = await api.stats({ startDate: range.start, endDate: range.end, accountIds: ints(input, "account_ids"), campaignIds: ints(input, "campaign_ids") });
      return out(`HeyReach stats ${range.start.slice(0, 10)} to ${range.end.slice(0, 10)}${ints(input, "campaign_ids").length ? ` for campaigns ${ints(input, "campaign_ids").join(", ")}` : ""}:\n${JSON.stringify(compact(stats))}`);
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
    case "account_status": {
      const id = int(input, "account_id");
      return id ? out(`Connection of LinkedIn sender ${id}:\n${json(await api.accountStatus(id))}`) : need("account_id", "from what: \"accounts\"");
    }
    case "proxy_countries":
      return out(`Proxy countries a sender can use (for heyreach_senders action "set_proxy"):\n${json(await api.proxyCountries())}`);
    case "campaign_sequence_full": {
      const id = int(input, "campaign_id");
      return id ? out(`Campaign ${id}, every message version in full (voice versions with length and transcript):\n${json(await api.campaignSequenceV2(id))}`) : need("campaign_id", "from what: \"campaigns\"");
    }
    case "stats_by_campaign": {
      const range = dates(input);
      if (!range) return fail("start_date and end_date must be dates like 2026-12-01.");
      const stats = await api.statsByCampaign({ startDate: range.start, endDate: range.end, accountIds: ints(input, "account_ids"), campaignIds: ints(input, "campaign_ids") });
      return out(`HeyReach stats per campaign ${range.start.slice(0, 10)} to ${range.end.slice(0, 10)}:\n${json(stats)}`);
    }
    case "blacklist":
    case "blacklist_companies": {
      const p = { offset, limit, search: str(input, "search") || undefined, matchingStatus: str(input, "matching_status") || undefined };
      const people = what === "blacklist";
      return out(pageText(`Blacklisted ${people ? "people" : "companies"} (an entry's id is what unblacklist takes)`, people ? await api.blacklistedLeads(p) : await api.blacklistedCompanies(p), offset));
    }
    case "email_job": {
      const id = int(input, "job_id");
      return id ? out(`Email lookup ${id}:\n${json(await api.enrichEmailJob(id))}`) : need("job_id", "from heyreach_leads action \"find_email\"");
    }
    case "voices":
      return out(`Voices (predefined and cloned):\n${json(await api.voices(str(input, "gender").toUpperCase() || undefined))}`);
    case "voice_usage": {
      const id = int(input, "voice_id");
      return id ? out(`Where voice ${id} is used:\n${json(await api.voiceUsage(id, str(input, "kind").toUpperCase() || undefined))}`) : need("voice_id", "from what: \"voices\"");
    }
    case "sender_voice": {
      const id = int(input, "account_id");
      return id ? out(`Voice of LinkedIn sender ${id}:\n${json(await api.senderVoice(id))}`) : need("account_id", "from what: \"accounts\"");
    }
    case "voice_clips":
      return out(`Uploaded voice clips:\n${json(await api.voiceClips({ offset, limit }))}`);
    case "voice_clip": {
      const id = int(input, "clip_id");
      return id ? out(`Voice clip ${id}:\n${json(await api.voiceClip(id))}`) : need("clip_id", "from what: \"voice_clips\"");
    }
    case "elevenlabs":
      return out(`ElevenLabs connection (the key itself is never returned):\n${json(maskKeys(await api.elevenLabs()))}`);
    case "elevenlabs_voices":
      return out(`ElevenLabs voices:\n${json(await api.elevenLabsVoices({ offset, limit, search: str(input, "search") || undefined }))}`);
    default:
      return fail(`what must be one of: ${Object.keys(READ_WORDS).join(", ")}.`);
  }
}

const json = (v: unknown) => JSON.stringify(compact(v));

/** A date range from start_date/end_date (default: the last 30 days), as ISO times. */
function dates(input: Input) {
  const end = str(input, "end_date") || new Date().toISOString();
  const start = str(input, "start_date") || new Date(Date.parse(end) - 30 * 86_400_000).toISOString();
  if (Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) return null;
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

async function orgRead(api: HeyReachOrgApi, input: Input): Promise<Result> {
  const what = str(input, "what");
  const offset = Math.max(0, Math.floor(Number(input.offset ?? 0)) || 0);
  const limit = int(input, "limit");
  const out = (text: string): Result => ({ text: cut(text), isError: false });
  /** Anything key-like in an organisation answer is hidden before it reaches the AI. */
  const m = (v: unknown) => maskKeys(v) as Page;
  const filters = { offset, limit, role: str(input, "role") || undefined, invitationStatus: strs(input, "invitation_status").length ? strs(input, "invitation_status") : undefined };
  switch (what) {
    case "workspaces":
      return out(pageText("HeyReach workspaces in your organisation", m(await api.workspaces({ offset, limit })), offset));
    case "api_keys": {
      const id = int(input, "workspace_id");
      if (!id) return fail('For what: "api_keys", give workspace_id.');
      return out(`API keys of workspace ${id} (hidden: only the last 4 characters are shown; the keys themselves are in HeyReach):\n${JSON.stringify(compact(maskKeys(await api.apiKeys(id), true)))}`);
    }
    case "users":
      return out(pageText("Users in your HeyReach organisation", m(await api.users(filters)), offset));
    case "user": {
      const id = int(input, "user_id");
      return id ? out(`HeyReach user ${id}:\n${json(maskKeys(await api.user(id)))}`) : fail('For what: "user", give user_id (from what: "users").');
    }
    case "workspace_users": {
      const id = int(input, "workspace_id");
      return id ? out(pageText(`Users of workspace ${id}`, m(await api.workspaceUsers(id, filters)), offset)) : fail('For what: "workspace_users", give workspace_id.');
    }
    case "senders":
      return out(pageText("LinkedIn senders across your HeyReach workspaces", m(await api.linkedInAccounts({ offset, limit, keyword: str(input, "keyword") || undefined, workspaceIds: ints(input, "workspace_ids") })), offset));
    default:
      return fail(`what must be one of: ${Object.keys(ORG_READ_WORDS).join(", ")}.`);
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
    excludeFromLeadBlacklist: bool(input, "exclude_lead_blacklist"),
    excludeFromCompanyBlacklist: bool(input, "exclude_company_blacklist"),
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
    const template = int(input, "template_campaign_id");
    const created = template
      ? await api.createFromTemplate({ ...(clean(settings) as CampaignSettings), campaignIdForTemplate: template, linkedInAccountIds: senders })
      : await api.createCampaign({ ...(clean(settings) as CampaignSettings), linkedInAccountIds: senders, ...(schedule ? { schedule } : {}), ...(hasSequence ? { sequence: input.sequence } : {}) });
    const id = Number((created as Record<string, unknown>).campaignId ?? (created as Record<string, unknown>).id ?? 0) || null;
    const steps = template ? ` Its steps and schedule are copied from campaign ${template}.` : hasSequence ? "" : " It has no steps yet: add them with heyreach_campaign_build (campaign_id + sequence).";
    return {
      text: `Created campaign${id ? ` ${id}` : ""} "${settings.name}" as a DRAFT. Nothing is sent yet.${steps} To start it, call heyreach_campaign_control action "start" (that asks the user again).`,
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
  const exclusions = [
    settings.excludeListId,
    settings.excludeContactedFromOtherCampaigns,
    settings.excludeHasOtherAccConversations,
    settings.excludeContactedFromSenderInOtherCampaign,
    settings.excludeFromLeadBlacklist,
    settings.excludeFromCompanyBlacklist,
  ];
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
  const add = ints(input, "add_account_ids");
  const remove = ints(input, "remove_account_ids");
  if (add.length) await step(`added senders ${add.join(", ")}`, () => api.addCampaignAccounts(campaignId, add));
  if (remove.length) await step(`removed senders ${remove.join(", ")}`, () => api.removeCampaignAccounts(campaignId, remove));
  if (schedule) await step("schedule", () => api.updateSchedule(campaignId, schedule));
  if (hasSequence) await step("steps (sequence)", () => api.updateSequence(campaignId, input.sequence));
  if (!done.length) return fail("Nothing to change: give name/list_id/exclusions, account_ids (or add_account_ids/remove_account_ids), schedule and/or sequence.");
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
  const who = linkedInUrl(str(input, "profile_url")) || str(input, "linkedin_id");
  if (action === "update_custom_fields") {
    const fields = fieldsFrom(input.custom_fields);
    if (!who || !Object.keys(fields).length) return fail("Give the lead's profile_url (or linkedin_id) and custom_fields.");
    if (campaignId) await api.updateCampaignLeadFields(campaignId, who, fields);
    else if (listId) await api.updateListLeadFields(listId, who, fields);
    else return fail("Give campaign_id or list_id.");
    return { text: `Updated custom fields ${Object.keys(fields).join(", ")} of ${who} in ${campaignId ? `campaign ${campaignId}` : `list ${listId}`}.`, isError: false };
  }
  if (action === "find_email") {
    if (!who) return fail("Give the lead's profile_url (or linkedin_id).");
    const job = await api.enrichEmail(linkedInUrl(str(input, "profile_url")) ? { profileUrl: who } : { leadMemberId: who });
    const jobId = job?.jobId ?? job?.id ?? job?.enrichmentJobId;
    const email = job?.email ?? job?.emailAddress;
    return {
      text: email
        ? `HeyReach found ${who}'s email: ${String(email)}.`
        : `HeyReach started looking for ${who}'s email${jobId ? ` (job_id ${String(jobId)}). Check back in a minute with heyreach_read what: "email_job", job_id ${String(jobId)}` : `: ${json(job)}`}.`,
      isError: false,
    };
  }
  return fail('action must be "add_to_campaign", "add_to_list", "stop_in_campaign", "remove_from_list", "update_custom_fields" or "find_email".');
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
    case "blacklist_people": {
      const people = blockedPeople(input.people);
      if (!people.length) return fail("Give people: [{ profile_url, email, linkedin_id or name }].");
      await api.blacklistLeads(people);
      return { text: `Blacklisted ${people.length} ${people.length === 1 ? "person" : "people"}: campaigns that skip the blacklist won't contact them.`, isError: false };
    }
    case "blacklist_companies": {
      const companies = blockedCompanies(input.companies);
      if (!companies.length) return fail("Give companies: [{ url, name }].");
      await api.blacklistCompanies(companies);
      return { text: `Blacklisted ${companies.length} compan${companies.length === 1 ? "y" : "ies"}.`, isError: false };
    }
    case "unblacklist_people":
    case "unblacklist_companies": {
      const ids = ints(input, "entry_ids").slice(0, 100);
      if (!ids.length) return fail("Give entry_ids.");
      if (action === "unblacklist_people") await api.unblacklistLeads(ids);
      else await api.unblacklistCompanies(ids);
      return { text: `Took ${ids.length} ${action === "unblacklist_people" ? (ids.length === 1 ? "person" : "people") : ids.length === 1 ? "company" : "companies"} off the blacklist (entries ${ids.join(", ")}).`, isError: false };
    }
    case "create_webhook":
    case "update_webhook": {
      const url = str(input, "url") ? webhookUrl(str(input, "url")) : "";
      if (str(input, "url") && !url) return fail("The webhook address must be a public https:// address.");
      const eventType = str(input, "event_type").toUpperCase();
      if (eventType && !WEBHOOK_EVENTS.includes(eventType)) return fail(`event_type must be one of ${WEBHOOK_EVENTS.join(", ")}.`);
      const campaignIds = ints(input, "campaign_ids");
      const { headers, problem } = headersFrom(input.custom_headers);
      if (problem) return fail(problem);
      const customHeaders = input.custom_headers === undefined ? undefined : headers;
      if (action === "create_webhook") {
        const name = str(input, "name") || `Baba ${eventType.toLowerCase()}`;
        if (!url || !eventType) return fail("Give url (https) and event_type.");
        await api.createWebhook({ webhookName: name.slice(0, 100), webhookUrl: url, eventType, ...(campaignIds.length ? { campaignIds } : {}), ...(headers.length ? { customHeaders: headers } : {}) });
        return { text: `Created webhook "${name}": ${eventType} events go to ${url}.${headers.length ? ` HeyReach doesn't confirm custom headers on writes; heyreach_read what: "webhook" shows the webhook (headers are never read back, they can hold secrets).` : ""}`, isError: false };
      }
      const id = int(input, "webhook_id");
      if (!id) return fail("Give webhook_id (from heyreach_read what: \"webhooks\").");
      const change = clean({ webhookName: str(input, "name") || undefined, webhookUrl: url || undefined, eventType: eventType || undefined, campaignIds: campaignIds.length ? campaignIds : undefined, isActive: bool(input, "active"), customHeaders });
      if (!Object.keys(change).length) return fail("Nothing to change: give name, url, event_type, campaign_ids, active or custom_headers.");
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
      return fail(`action must be one of: ${MANAGE_ACTIONS.join(", ")}.`);
  }
}

/** A LinkedIn sender's upkeep: reconnect, log in again, refresh, proxy, inbox sync, remove. */
async function sendersTool(api: HeyReachApi, input: Input): Promise<Result> {
  const id = int(input, "account_id");
  if (!id) return fail("Give account_id.");
  const action = str(input, "action");
  const done = (text: string): Result => ({ text, isError: false });
  switch (action) {
    case "reconnect":
      await api.reconnectAccount(id);
      return done(`Asked HeyReach to reconnect sender ${id}. If LinkedIn wants a code or a new password, the person finishes that in HeyReach.`);
    case "relogin_sales_navigator":
      await api.reloginSalesNavigator(id);
      return done(`Asked HeyReach to log sender ${id} into Sales Navigator again.`);
    case "relogin_recruiter":
      await api.reloginRecruiter(id);
      return done(`Asked HeyReach to log sender ${id} into LinkedIn Recruiter again.`);
    case "resync":
      await api.resyncAccount(id);
      return done(`Asked HeyReach to refresh sender ${id}'s profile details.`);
    case "set_proxy": {
      const code = str(input, "country_code").toUpperCase();
      await api.updateProxy(id, code);
      return done(`Sender ${id} now uses a HeyReach proxy in ${code}.`);
    }
    case "set_inbox_sync":
      await api.updateInboxSync(id, str(input, "mode"));
      return done(`Inbox sync of sender ${id} set to ${str(input, "mode")}.`);
    case "remove":
      await api.removeAccount(id, bool(input, "force"));
      return done(`Removed sender ${id} from HeyReach. Adding it back needs the person's LinkedIn login in HeyReach.`);
    default:
      return fail(`action must be one of: ${SENDER_ACTIONS.join(", ")}.`);
  }
}

/** Organisation changes (approved by a person each time). Created API keys never reach the AI. */
async function orgManage(api: HeyReachOrgApi, input: Input): Promise<Result> {
  const action = str(input, "action");
  const done = (text: string): Result => ({ text, isError: false });
  const emails = strs(input, "emails");
  const inviter = str(input, "inviter_email");
  /** Invitations come back as links; shown so the user can pass them on (HeyReach sends no email). */
  const invited = (r: unknown, role: string) =>
    done(
      `Invited ${emails.length} ${role}${emails.length === 1 ? "" : "s"}. HeyReach doesn't email them: give each person their invitation link (only to them; anyone with a link can join):\n${JSON.stringify(compact(maskKeys(r)))}`,
    );
  switch (action) {
    case "create_workspace": {
      const r = await api.createWorkspace(str(input, "name"), int(input, "seats_limit"));
      return done(`Created HeyReach workspace "${str(input, "name")}"${r?.id ?? r?.workspaceId ? ` (workspace_id ${String(r.id ?? r.workspaceId)})` : ""}.`);
    }
    case "update_workspace": {
      const id = int(input, "workspace_id")!;
      await api.updateWorkspace(id, { workspaceName: str(input, "name") || undefined, seatsLimit: removesSeatLimit(input) ? null : int(input, "seats_limit") });
      return done(`Workspace ${id} updated.`);
    }
    case "create_api_key": {
      const id = int(input, "workspace_id")!;
      const type = str(input, "key_type").toUpperCase() || "PUBLIC";
      const r = await api.createApiKey(id, type);
      const masked = JSON.stringify(compact(maskKeys(r, true)));
      return done(`Created a ${type} API key for workspace ${id}. The key isn't shown here (it's a secret): copy it from that workspace in HeyReach. What HeyReach answered, with the key hidden: ${masked}`);
    }
    case "invite_admins":
      return invited(await api.inviteAdmins(inviter, emails), "organisation admin");
    case "invite_managers":
      return invited(await api.inviteManagers(inviter, emails, ints(input, "workspace_ids")), "manager");
    case "invite_members":
      return invited(await api.inviteMembers(inviter, emails, ints(input, "workspace_ids"), permissionsFrom(input.permissions)), "member");
    case "delete_sender": {
      const id = int(input, "account_id")!;
      await api.deleteLinkedInAccount(id, bool(input, "force"));
      return done(`Deleted LinkedIn sender ${id} from the organisation.`);
    }
    case "move_sender": {
      const id = int(input, "account_id")!;
      await api.moveLinkedInAccount(id, int(input, "workspace_id")!);
      return done(`Moved LinkedIn sender ${id} to workspace ${int(input, "workspace_id")}.`);
    }
    default:
      return fail(`action must be one of: ${ORG_ACTIONS.join(", ")}.`);
  }
}
