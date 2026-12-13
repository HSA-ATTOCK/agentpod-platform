import "server-only";
import type { AppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { credentialSource, withConnectionUse } from "./sharing";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { decrypt, encrypt } from "./crypto";
import {
  compact,
  createHeyReachApi,
  createHeyReachOrgApi,
  describeSequence,
  HeyReachError,
  MATCHING_STATUSES,
  MEMBER_PERMISSIONS,
  sequenceV2,
  linkedInUrl,
  maskKeys,
  readLeads,
  SECRET_HEADER,
  TAG_COLORS,
  WEBHOOK_EVENTS,
  audioType,
  type Audio,
  type BlacklistAdded,
  type BlockedLead,
  type CampaignSettings,
  type CustomProxy,
  type VoicePick,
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
  const source = await credentialSource(row.id, workspaceId);
  const { data: cred } = await db.from("integration_credentials").select("secret_enc").eq("integration_id", source.id).maybeSingle();
  if (!cred) return null;
  return { id: row.id, config: row.config as unknown as T, key: decrypt(cred.secret_enc) };
}

export const heyreachConnection = (workspaceId: string) => connectionFor<HeyReachConfig>(workspaceId, HEYREACH_PROVIDER);
export const heyreachOrgConnection = (workspaceId: string) => connectionFor<HeyReachOrgConfig>(workspaceId, HEYREACH_ORG_PROVIDER);

/** What the Integrations page shows (never the key). */
export async function heyreachSummary(workspaceId: string) {
  const conn = await withConnectionUse("read", () => heyreachConnection(workspaceId)).catch(() => null);
  return conn ? { accounts: conn.config.accounts ?? 0, connectedAt: conn.config.connectedAt ?? null } : null;
}

export async function heyreachOrgSummary(workspaceId: string) {
  const conn = await withConnectionUse("read", () => heyreachOrgConnection(workspaceId)).catch(() => null);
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

// ---- Logging a LinkedIn account into HeyReach (only from the secure form, never through the AI) ----

/** What the secure form sends. The password, cookies and proxy login go to HeyReach and are never stored by Baba. */
export type LinkedInLogin = {
  how: "password" | "cookies";
  email?: string;
  password?: string;
  /** The authenticator app's secret key (optional), so HeyReach can answer LinkedIn's 2-step check itself. */
  twoFactorKey?: string;
  liAt?: string;
  jsessionId?: string;
  userAgent?: string;
  /** A HeyReach proxy country (two letters), or the person's own proxy. */
  country?: string;
  proxy?: CustomProxy;
  inboxMode?: string;
};

async function workspaceApi(ctx: AppContext) {
  const conn = await heyreachConnection(ctx.workspace.id);
  if (!conn) throw new Error("Connect HeyReach first (its API key), then log the LinkedIn account in.");
  return apiFor(conn.key);
}

const proxyProblem = (p?: CustomProxy) =>
  !p ? null : !/^[a-z0-9.-]{1,253}$/i.test(p.host ?? "") || !(Number(p.port) >= 1 && Number(p.port) <= 65535) || !p.username || !p.password ? "Fill in the proxy's host, port, username and password." : null;

/** Checks the form before anything goes to HeyReach. Returns what to fix, or null. */
export function linkedInLoginProblem(l: LinkedInLogin): string | null {
  if (l.how === "password") {
    if (!l.email || !EMAIL.test(l.email)) return "Enter the LinkedIn account's email address.";
    if (!l.password) return "Enter the LinkedIn password.";
  } else if (l.how === "cookies") {
    if (!l.liAt || l.liAt.length < 20 || /\s/.test(l.liAt)) return "Paste the li_at cookie's value (a long code, no spaces).";
    if (!l.jsessionId || /\s/.test(l.jsessionId)) return "Paste the JSESSIONID cookie's value.";
  } else return "Choose how to log in: email and password, or cookies.";
  if (l.country && l.proxy) return "Choose a HeyReach proxy country or your own proxy, not both.";
  if (!l.country && !l.proxy) return "Choose a proxy country (or enter your own proxy).";
  if (l.country && !/^[A-Za-z]{2}$/.test(l.country)) return "The proxy country is two letters, like US.";
  if (l.inboxMode && !["AllTime", "HeyReachOnly"].includes(l.inboxMode)) return "Choose how much of the inbox to sync.";
  return proxyProblem(l.proxy);
}

/** Starts the login. HeyReach answers straight away; the form then follows linkedInStatus (and asks for a PIN if needed). */
export async function connectLinkedIn(ctx: AppContext, l: LinkedInLogin) {
  const problem = linkedInLoginProblem(l);
  if (problem) throw new Error(problem);
  const api = await workspaceApi(ctx);
  const common = {
    proxyCountryCode: l.country?.toUpperCase(),
    customProxy: l.proxy ? { host: l.proxy.host, port: Number(l.proxy.port), username: l.proxy.username, password: l.proxy.password } : undefined,
    inboxScrapeMode: l.inboxMode || "AllTime",
  };
  const r =
    l.how === "password"
      ? await api.connectAccount({ username: l.email!, password: l.password!, twoFactorAuthKey: l.twoFactorKey || undefined, ...common })
      : await api.connectWithCookies({
          cookies: [
            { name: "li_at", value: l.liAt!, domain: ".linkedin.com", path: "/" },
            { name: "JSESSIONID", value: l.jsessionId!.replace(/^"|"$/g, ""), domain: ".linkedin.com", path: "/" },
          ],
          userAgent: l.userAgent?.slice(0, 500) || undefined,
          ...common,
        });
  const accountId = Number(r?.linkedInAccountId) || null;
  // Recorded without the login details
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.heyreach_linkedin_login", targetType: "heyreach", targetId: String(accountId ?? ""), details: { how: l.how } });
  return { accountId };
}

/** Where a login (or reconnect) is: HeyReach's status, why it failed, whose profile it is. */
export async function linkedInStatus(ctx: AppContext, accountId: number) {
  const r = await (await workspaceApi(ctx)).accountStatus(accountId);
  const profile = asObject(r.profile);
  return {
    status: typeof r.status === "string" ? r.status : "Unknown",
    failureReason: typeof r.failureReason === "string" && r.failureReason ? r.failureReason.slice(0, 300) : null,
    name: typeof profile.fullName === "string" ? profile.fullName.slice(0, 120) : null,
  };
}

/** The code LinkedIn sent (email or app) during a login. */
export async function submitLinkedInPin(ctx: AppContext, accountId: number, pin: string) {
  const code = pin.trim();
  if (!/^[0-9A-Za-z]{4,10}$/.test(code)) throw new Error("Enter the code LinkedIn sent (usually 6 digits).");
  await (await workspaceApi(ctx)).submitPin(accountId, code);
}

/** Moves a sender to the person's own proxy (its login goes to HeyReach, not through the chat). */
export async function setOwnProxy(ctx: AppContext, accountId: number, proxy: CustomProxy) {
  const problem = proxyProblem(proxy) ?? (proxy ? null : "Fill in the proxy.");
  if (problem) throw new Error(problem);
  await (await workspaceApi(ctx)).updateProxyCustom(accountId, { host: proxy.host, port: Number(proxy.port), username: proxy.username, password: proxy.password });
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: ctx.workspace.id, action: "integration.heyreach_own_proxy", targetType: "heyreach", targetId: String(accountId) });
}

/** For the form's country list. */
export async function linkedInProxyCountries(ctx: AppContext) {
  const r = await (await workspaceApi(ctx)).proxyCountries();
  const list = Array.isArray(r) ? r : Array.isArray(asObject(r).items) ? (asObject(r).items as unknown[]) : [];
  return list
    .map((c) => (typeof c === "string" ? { code: c, name: c } : { code: String(asObject(c).code ?? asObject(c).countryCode ?? ""), name: String(asObject(c).name ?? asObject(c).countryName ?? asObject(c).code ?? "") }))
    .filter((c) => /^[A-Za-z]{2}$/.test(c.code))
    .slice(0, 250);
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

/** A member's permissions: { viewCampaigns: true, … }, only HeyReach's 14 switch names (MEMBER_PERMISSIONS). */
export function permissionsFrom(raw: unknown): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(asObject(raw))
      .filter(([k, v]) => MEMBER_PERMISSIONS.includes(k) && typeof v === "boolean")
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
        Object.entries({ profileUrl: linkedInUrl(s("profile_url") ?? "") || undefined, email: email && EMAIL.test(email) ? email : undefined, linkedInProfileId: s("linkedin_id"), fullName: s("name")?.slice(0, 200) }).filter(([, v]) => v),
      ) as BlockedLead;
    })
    .filter((p) => Object.keys(p).length)
    .slice(0, 100);
}

/** Companies for the blacklist: a LinkedIn company page (url), a name, or both. At most 100. (HeyReach refuses school pages.) */
export function blockedCompanies(raw: unknown): { url?: string; name?: string }[] {
  return (Array.isArray(raw) ? raw : [])
    .map((item) => {
      const r = asObject(item);
      const url = typeof r.url === "string" && /^https?:\/\/([a-z0-9-]+\.)*linkedin\.com\/(company|showcase)\/[^/\s]+/i.test(r.url.trim()) ? r.url.trim() : undefined;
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
  "heyreach_voice",
  "heyreach_org_read",
  "heyreach_org_manage",
]);
/** Every change waits for approval, every time (never trusted: it acts under the person's LinkedIn name). */
export const HEYREACH_NEEDS_APPROVAL = new Set([
  "heyreach_send_message",
  "heyreach_campaign_build",
  "heyreach_campaign_control",
  "heyreach_leads",
  "heyreach_manage",
  "heyreach_senders",
  "heyreach_voice",
  "heyreach_org_manage",
]);
/** Secure boxes in the chat: the API keys, and logging a LinkedIn account in (password or cookies, PIN, own proxy). */
export const HEYREACH_CARD_TOOLS = new Set(["heyreach_connect", "heyreach_org_connect", "heyreach_linkedin_login"]);

/** Files for the voice tools, provided by the chat: audio Baba saved to its outputs, and audio to hand to Baba. */
export type HeyReachFiles = {
  /** An audio file from /mnt/session/outputs/ (by exact name), or what's wrong. */
  load(fileName: string): Promise<Audio | string>;
  /** Puts a file into Baba's workspace and returns its path there. */
  save(fileName: string, bytes: Uint8Array, contentType: string): Promise<string>;
};
/** Organisation-wide changes (workspaces, users, keys, moving senders): owners and admins only. */
const ORG_TOOLS = new Set(["heyreach_org_read", "heyreach_org_manage"]);
/** Same rule as canManage in data/context (not imported: that file pulls in Next's page code, which the tests can't load). */
const canManage = (role: string) => role === "owner" || role === "admin";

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
  account_proxy: "Reading a LinkedIn sender's proxy",
  voice_message: "Fetching a LinkedIn voice message",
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
  heyreach_voice: "Changing HeyReach voices",
  heyreach_linkedin_login: "Asking you to log a LinkedIn account into HeyReach",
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
        return `Change how HeyReach syncs LinkedIn sender ${account}'s inbox: ${inboxMode(input) === "HeyReachOnly" ? "only conversations HeyReach started" : inboxMode(input) === "AllTime" ? "all conversations, from all time" : str(input, "mode") || "?"}`;
      case "remove":
        return `REMOVE LinkedIn sender ${account} from HeyReach${input.force === true ? ", taking it off its running campaigns first" : ""}. Adding it back needs the person's LinkedIn login in HeyReach.`;
      default:
        return `Change LinkedIn sender ${account} in HeyReach`;
    }
  }
  if (name === "heyreach_voice") {
    const account = int(input, "account_id") ?? "?";
    switch (str(input, "action")) {
      case "clone_voice":
        return `Clone a voice in HeyReach from the recording ${quote(str(input, "file_name"), 120)}${str(input, "name") ? `, named ${quote(str(input, "name"), 80)}` : ""}. You confirm the person whose voice it is agreed to it being cloned and used for LinkedIn voice notes.`;
      case "upload_clip":
        return `Upload the recording ${quote(str(input, "file_name"), 120)} to HeyReach as a voice clip for campaign voice notes (sent as it is, not cloned)`;
      case "delete_voice":
        return `DELETE cloned voice ${int(input, "voice_id") ?? "?"} from HeyReach (senders using it lose their voice)`;
      case "set_sender_voice":
        return `Give LinkedIn sender ${account} ${voiceWords(voicePick(input))} for HeyReach voice notes`;
      case "remove_sender_voice":
        return `Take the voice away from LinkedIn sender ${account} in HeyReach (campaigns with spoken voice notes can't start for it)`;
      case "set_sender_voices": {
        const list = voiceAssignments(input.assignments);
        return `Set the voices of ${list.length} LinkedIn sender${list.length === 1 ? "" : "s"} in HeyReach (all or nothing): ${list
          .slice(0, 10)
          .map((a) => `sender ${a.accountId}: ${voiceWords(a)}`)
          .join("; ")}${list.length > 10 ? ` and ${list.length - 10} more` : ""}`;
      }
      case "refresh_elevenlabs":
        return "Re-sync HeyReach's copy of your ElevenLabs voice library";
      default:
        return `Change HeyReach voices (${str(input, "action")})`;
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
        const seats = int(input, "seats_limit") ? `, seat limit ${int(input, "seats_limit")}` : "";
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
          .map((p) => p.profileUrl ?? p.email ?? p.fullName ?? p.linkedInProfileId)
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
      if ((campaignId || int(input, "template_campaign_id")) && (bool(input, "exclude_lead_blacklist") !== undefined || bool(input, "exclude_company_blacklist") !== undefined)) {
        return "HeyReach only takes exclude_lead_blacklist / exclude_company_blacklist when a new campaign is built from steps (not when copying a campaign or changing one). New campaigns skip blacklisted people and companies unless told otherwise.";
      }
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
      if (action === "set_inbox_sync") return inboxMode(input) ? null : 'Give mode: "AllTime" (sync every conversation) or "HeyReachOnly" (only conversations HeyReach started).';
      return SENDER_ACTIONS.includes(action) ? null : `action must be one of: ${SENDER_ACTIONS.join(", ")}.`;
    }
    case "heyreach_voice":
      return voicePrecheck(action, input);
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
        case "blacklist_people": {
          const raw = Array.isArray(input.people) ? input.people : [];
          if (raw.length > 100) return "At most 100 people at a time.";
          // Say which entry is unusable rather than quietly leaving it out
          const bad = raw.findIndex((p) => !blockedPeople([p]).length);
          if (bad >= 0) return `Person ${bad + 1} has nothing usable: give a LinkedIn profile_url, a valid email, linkedin_id or name.`;
          return raw.length ? null : "Give people: [{ profile_url, email, linkedin_id or name }] (1–100; each needs at least one).";
        }
        case "blacklist_companies": {
          const raw = Array.isArray(input.companies) ? input.companies : [];
          if (raw.length > 100) return "At most 100 companies at a time.";
          const bad = raw.findIndex((c) => {
            const url = c && typeof c === "object" ? (c as Input).url : undefined;
            return (typeof url === "string" && url.trim() && !blockedCompanies([{ url }]).length) || !blockedCompanies([c]).length;
          });
          if (bad >= 0) return `Company ${bad + 1}: the url must be its LinkedIn company page (linkedin.com/company/… or /showcase/…; HeyReach doesn't take school pages), or give just a name.`;
          return raw.length ? null : "Give companies: [{ url (their LinkedIn page, linkedin.com/company/…), name }] (1–100; each needs at least one).";
        }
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
const VOICE_ACTIONS = ["clone_voice", "upload_clip", "delete_voice", "set_sender_voice", "remove_sender_voice", "set_sender_voices", "refresh_elevenlabs"];
const AUDIO_NAME = /^[\w][\w .()-]{0,150}\.(mp3|wav|m4a|mp4|ogg|oga|webm|weba|aac|flac)$/i;

/** "AllTime" or "HeyReachOnly" (HeyReach's documented values), whatever the case; null otherwise. */
function inboxMode(input: Input) {
  const mode = str(input, "mode").replace(/[\s_-]/g, "").toLowerCase();
  return mode === "alltime" || mode === "0" ? "AllTime" : mode === "heyreachonly" || mode === "1" ? "HeyReachOnly" : null;
}

/** Exactly one of predefined_voice_id, custom_voice_id or elevenlabs_voice_id. */
function voicePick(raw: Input): VoicePick {
  const n = (k: string) => (Number.isInteger(Number(raw[k])) && Number(raw[k]) > 0 ? Number(raw[k]) : undefined);
  const eleven = typeof raw.elevenlabs_voice_id === "string" && /^[\w-]{3,100}$/.test(raw.elevenlabs_voice_id.trim()) ? raw.elevenlabs_voice_id.trim() : undefined;
  return Object.fromEntries(Object.entries({ predefinedVoiceId: n("predefined_voice_id"), customVoiceId: n("custom_voice_id"), elevenLabsVoiceId: eleven }).filter(([, v]) => v !== undefined)) as VoicePick;
}
const voiceWords = (v: VoicePick) =>
  v.predefinedVoiceId ? `predefined voice ${v.predefinedVoiceId}` : v.customVoiceId ? `cloned voice ${v.customVoiceId}` : v.elevenLabsVoiceId ? `ElevenLabs voice ${v.elevenLabsVoiceId}` : "no voice given";
function voiceAssignments(raw: unknown) {
  return (Array.isArray(raw) ? raw : []).slice(0, 100).map((item) => {
    const r = asObject(item);
    const gender = typeof r.gender === "string" ? r.gender.toUpperCase() : "";
    return { accountId: Number(r.account_id) || 0, ...voicePick(r), ...(["MALE", "FEMALE", "UNKNOWN"].includes(gender) ? { genderOverride: gender } : {}) };
  });
}

function voicePrecheck(action: string, input: Input): string | null {
  const one = (pick: VoicePick) => Object.keys(pick).length === 1;
  switch (action) {
    case "clone_voice":
      if (!AUDIO_NAME.test(str(input, "file_name"))) return "Give file_name: an audio file (mp3, wav, m4a, ogg, webm, aac or flac) saved in /mnt/session/outputs/, 15 to 30 seconds of the person speaking.";
      if (input.consent_confirmed !== true) return "Cloning someone's voice needs their consent. Ask the user to confirm the person whose voice it is agreed, then set consent_confirmed: true.";
      if (input.gender !== undefined && !["MALE", "FEMALE"].includes(str(input, "gender").toUpperCase())) return 'gender is "MALE" or "FEMALE".';
      return null;
    case "upload_clip":
      return AUDIO_NAME.test(str(input, "file_name")) ? null : "Give file_name: an audio file (mp3, wav, m4a, ogg, webm, aac or flac, up to 50 seconds) saved in /mnt/session/outputs/.";
    case "delete_voice":
      return int(input, "voice_id") ? null : 'Give voice_id: a cloned (CUSTOM) voice from heyreach_read what: "voices".';
    case "set_sender_voice":
      if (!int(input, "account_id")) return "Give account_id (the LinkedIn sender).";
      return one(voicePick(input)) ? null : 'Give exactly one of predefined_voice_id, custom_voice_id (from heyreach_read what: "voices") or elevenlabs_voice_id.';
    case "remove_sender_voice":
      return int(input, "account_id") ? null : "Give account_id (the LinkedIn sender).";
    case "set_sender_voices": {
      const list = voiceAssignments(input.assignments);
      if (!list.length) return "Give assignments: [{ account_id, predefined_voice_id | custom_voice_id | elevenlabs_voice_id }].";
      const bad = list.findIndex((a) => !a.accountId || !one(voicePick({ predefined_voice_id: a.predefinedVoiceId, custom_voice_id: a.customVoiceId, elevenlabs_voice_id: a.elevenLabsVoiceId })));
      return bad >= 0 ? `Assignment ${bad + 1} needs account_id and exactly one voice id.` : null;
    }
    case "refresh_elevenlabs":
      return null;
    default:
      return `action must be one of: ${VOICE_ACTIONS.join(", ")}.`;
  }
}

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
      if (input.seats_limit !== undefined && !(Number(input.seats_limit) >= 1)) return "seats_limit is a number of seats, 1 or more (HeyReach's API can't remove a workspace's seat limit; that's done in HeyReach).";
      return str(input, "name") || int(input, "seats_limit") ? null : "Give name and/or seats_limit.";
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
      if (action === "invite_members") {
        const unknown = Object.keys(asObject(input.permissions)).filter((k) => !MEMBER_PERMISSIONS.includes(k));
        if (unknown.length) return `Unknown permission ${unknown.slice(0, 5).join(", ")}. HeyReach's are: ${MEMBER_PERMISSIONS.join(", ")}.`;
        if (!Object.values(permissionsFrom(input.permissions)).some(Boolean)) return 'Give permissions, e.g. { "viewCampaigns": true, "viewLeadLists": true, "viewLinkedInSenderInboxes": true }.';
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

export async function runHeyReachTool(name: string, input: Input, scope: { ctx: AppContext; files?: HeyReachFiles }): Promise<Result> {
  const { ctx, files } = scope;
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
        return await readTool(api, input, files);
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
      case "heyreach_voice":
        result = await voiceTool(api, input, files);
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

async function readTool(api: HeyReachApi, input: Input, files?: HeyReachFiles): Promise<Result> {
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
      // HeyReach's pages start at 0; `page` here starts at 1 like everywhere else in the chat
      const page = Math.max(1, int(input, "page") ?? 1);
      return out(`LinkedIn connections of sender ${id}, page ${page}:\n${JSON.stringify(compact(await api.network({ senderId: id, pageNumber: page - 1, pageSize: limit })))}`);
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
      const status = MATCHING_STATUSES.find((m) => m.toLowerCase() === str(input, "matching_status").toLowerCase());
      if (str(input, "matching_status") && !status) return fail(`matching_status must be one of ${MATCHING_STATUSES.join(", ")}.`);
      const p = { offset, limit, search: str(input, "search") || undefined, matchingStatus: status };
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
    case "account_proxy": {
      const id = int(input, "account_id");
      if (!id) return need("account_id", "the sender");
      // A custom proxy comes back with its login: the password never goes to the AI
      const proxy = await api.accountProxy(id);
      const rest = { ...proxy };
      delete rest.password;
      return out(`Proxy of LinkedIn sender ${id}${proxy.isCustomProxy ? " (the sender's own proxy; its password is hidden)" : ""}:\n${JSON.stringify(compact(maskKeys(rest)))}`);
    }
    case "voice_message": {
      const id = int(input, "account_id");
      const conversation = str(input, "conversation_id");
      const message = str(input, "message_id");
      if (!id || !conversation || !message) return need("account_id, conversation_id and message_id", "from what: \"conversation\": a message whose type is voice_note");
      if (!files) return fail("Voice messages can only be fetched in a chat.");
      const audio = await api.voiceMessageAudio(id, conversation, message);
      const ext = /mpeg|mp3/.test(audio.contentType) ? "mp3" : /ogg/.test(audio.contentType) ? "ogg" : /wav/.test(audio.contentType) ? "wav" : "m4a";
      const path = await files.save(`heyreach-voice-${message.replace(/[^\w-]+/g, "").slice(0, 40) || "message"}.${ext}`, audio.bytes, audio.contentType);
      return out(`Saved the voice message (${Math.max(1, Math.round(audio.bytes.length / 1024))} KB, ${audio.contentType}) at ${path}. To give it to the user, copy it to /mnt/session/outputs/. HeyReach's transcript, when there is one, is on the message in what: "conversation".`);
    }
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

/** A workspace from the organisation's list (HeyReach has no "get one workspace" endpoint). */
async function findWorkspace(api: HeyReachOrgApi, id: number) {
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = await api.workspaces({ offset, limit: 100 });
    const found = (page.items ?? []).find((w) => Number(w.id ?? w.workspaceId) === id);
    if (found) return found;
    if ((page.items ?? []).length < 100) return null;
  }
  return null;
}

/**
 * GetWorkspaceApiKeys answers { apiKeys: { publicApi, n8N, make, zapier, mcp } }: every value is a key.
 * They're all replaced by their last 4 characters, whatever their names; anything else goes through maskKeys.
 */
export function hideApiKeys(raw: unknown): unknown {
  const r = asObject(raw);
  const keys = asObject(r.apiKeys);
  const hidden = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, typeof v === "string" && v ? `••••${v.slice(-4)}` : v === null ? null : "[hidden]"]));
  return maskKeys({ ...r, ...(r.apiKeys !== undefined ? { apiKeys: Array.isArray(r.apiKeys) ? maskKeys(r.apiKeys, true) : hidden } : {}) }, true);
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
      return out(`API keys of workspace ${id} (hidden: only the last 4 characters are shown; the keys themselves are in HeyReach):\n${JSON.stringify(compact(hideApiKeys(await api.apiKeys(id))))}`);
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
  // Voice notes, message versions and "they replied" exits go through HeyReach's V2 endpoints; so does a new
  // campaign with a blacklist choice (only CreateV2 takes those)
  let voice = false;
  if (hasSequence) {
    const checked = describeSequence(input.sequence);
    if (checked.problems.length) return fail(`The sequence needs fixing before it goes to HeyReach:\n- ${checked.problems.slice(0, 8).join("\n- ")}`);
    voice = checked.v2;
  }
  if (!campaignId && (settings.excludeFromLeadBlacklist !== undefined || settings.excludeFromCompanyBlacklist !== undefined)) voice = true;
  const sequence = hasSequence ? (voice ? sequenceV2(input.sequence) : input.sequence) : undefined;
  if (settings.name && settings.name.length > 50) return fail("HeyReach campaign names are 1–50 characters.");
  if (!campaignId) {
    if (!settings.name || !settings.linkedInUserListId || !senders.length) return fail("To create a campaign give name, list_id (a lead list) and account_ids (the LinkedIn senders). Add sequence (the steps) and, if wanted, schedule.");
    const template = int(input, "template_campaign_id");
    const created = template
      ? await api.createFromTemplate({ ...(clean(settings) as CampaignSettings), campaignIdForTemplate: template, linkedInAccountIds: senders })
      : await (voice ? api.createCampaignV2 : api.createCampaign)({ ...(clean(settings) as CampaignSettings), linkedInAccountIds: senders, ...(schedule ? { schedule } : {}), ...(hasSequence ? { sequence } : {}) });
    const id = Number((created as Record<string, unknown>).campaignId ?? (created as Record<string, unknown>).id ?? 0) || null;
    const steps = template
      ? ` Its steps and schedule are copied from campaign ${template}.`
      : hasSequence
        ? /"VOICE"/i.test(JSON.stringify(input.sequence))
          ? " Its voice notes need a voice for every sender before it can start (heyreach_voice action \"set_sender_voice\")."
          : ""
        : " It has no steps yet: add them with heyreach_campaign_build (campaign_id + sequence).";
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
    // UpdateSettings replaces every setting: anything left out goes back to its default (off). So the
    // current name, list and exclusions are read first and sent back with the changes.
    const current = await api.campaign(campaignId);
    const flag = (given: boolean | undefined, now: unknown) => (given !== undefined ? given : now === true);
    const name = settings.name || (typeof current.name === "string" ? current.name : undefined);
    const list = settings.linkedInUserListId || Number(current.linkedInUserListId ?? current.listId ?? 0) || undefined;
    if (!name || !list) return fail("Couldn't tell the campaign's current name or lead list: give both name and list_id.");
    const full = {
      campaignId,
      name,
      linkedInUserListId: list,
      excludeContactedFromOtherCampaigns: flag(settings.excludeContactedFromOtherCampaigns, current.excludeInOtherCampaigns ?? current.excludeContactedFromOtherCampaigns),
      excludeHasOtherAccConversations: flag(settings.excludeHasOtherAccConversations, current.excludeHasOtherAccConversations),
      excludeContactedFromSenderInOtherCampaign: flag(settings.excludeContactedFromSenderInOtherCampaign, current.excludeContactedFromSenderInOtherCampaign),
      excludeListId: settings.excludeListId ?? (Number(current.excludeListId) || null),
    };
    await step(`settings (name "${name}", list ${list})`, () => api.updateSettings(full as CampaignSettings & { campaignId: number }));
  }
  if (senders.length) await step(`senders (${senders.join(", ")})`, () => api.updateAccounts(campaignId, senders));
  const add = ints(input, "add_account_ids");
  const remove = ints(input, "remove_account_ids");
  if (add.length) {
    // HeyReach adds each sender on its own and says which ones it couldn't add (and why)
    let refused: string[] = [];
    await step(`added senders ${add.join(", ")}`, async () => {
      const r = (await api.addCampaignAccounts(campaignId, add)) as { linkedInAccountAdditionResults?: { id?: number; success?: boolean; errorStatus?: unknown }[] };
      refused = (r?.linkedInAccountAdditionResults ?? []).filter((x) => x && x.success === false).map((x) => `${x.id} (${String(x.errorStatus ?? "refused")})`);
    });
    if (refused.length) done[done.length - 1] = `asked to add senders ${add.join(", ")}; HeyReach didn't add ${refused.join(", ")}`;
  }
  if (remove.length) await step(`removed senders ${remove.join(", ")}`, () => api.removeCampaignAccounts(campaignId, remove));
  if (schedule) await step("schedule", () => api.updateSchedule(campaignId, schedule));
  if (hasSequence)
    await step(voice ? "steps (sequence, with voice notes)" : "steps (sequence)", () => (voice ? api.updateSequenceV2(campaignId, sequence) : api.updateSequence(campaignId, sequence)));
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
      return { text: blacklistAnswer(await api.blacklistLeads(people), people.length, "person", "people"), isError: false };
    }
    case "blacklist_companies": {
      const companies = blockedCompanies(input.companies);
      if (!companies.length) return fail("Give companies: [{ url, name }].");
      return { text: blacklistAnswer(await api.blacklistCompanies(companies), companies.length, "company", "companies"), isError: false };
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
/** HeyReach answers 200 even when some entries didn't land, so its own counts and reasons are reported. */
function blacklistAnswer(r: BlacklistAdded | null, sent: number, one: string, many: string) {
  if (!r || typeof r !== "object" || r.added === undefined) return `Sent ${sent} ${sent === 1 ? one : many} to the blacklist.`;
  const parts = [`Blacklisted ${r.added} new ${r.added === 1 ? one : many} (of ${sent} sent): campaigns that skip the blacklist won't contact them.`];
  if (r.duplicates?.length) parts.push(`Already on it: ${r.duplicates.slice(0, 10).join(", ")}${r.duplicates.length > 10 ? "…" : ""}.`);
  if (r.validationErrors?.length) parts.push(`Not added: ${r.validationErrors.slice(0, 10).join("; ")}${r.validationErrors.length > 10 ? "…" : ""}.`);
  const ids = (r.entries ?? []).map((e) => e.id).filter(Boolean);
  if (ids.length) parts.push(`Entry ids (unblacklist takes these): ${ids.slice(0, 100).join(", ")}.`);
  return parts.join(" ");
}

/** Voices (approved by a person each time). Audio comes from Baba's outputs folder, never from the chat. */
async function voiceTool(api: HeyReachApi, input: Input, files?: HeyReachFiles): Promise<Result> {
  const action = str(input, "action");
  const done = (text: string): Result => ({ text, isError: false });
  const audio = async () => {
    if (!files) return "Audio files can only be used in a chat.";
    const loaded = await files.load(str(input, "file_name").split("/").pop()!);
    if (typeof loaded === "string") return loaded;
    const type = audioType(loaded.fileName, loaded.contentType);
    if (!type) return `${loaded.fileName} isn't an audio type HeyReach takes (mp3, wav, m4a, ogg, webm, aac or flac).`;
    if (loaded.bytes.length > 25 * 1024 * 1024) return "That file is over 25 MB, HeyReach's limit.";
    return { ...loaded, contentType: type };
  };
  const warnings = (w?: { code: string; message: string }[]) => (w?.length ? w.map((x) => `${x.code}: ${x.message}`).join("; ") : "");
  switch (action) {
    case "clone_voice": {
      const file = await audio();
      if (typeof file === "string") return fail(file);
      // One request id per recording: resending it (after warnings or a timeout) never makes a second voice
      const requestId = /^[0-9a-f-]{36}$/i.test(str(input, "request_id")) ? str(input, "request_id") : crypto.randomUUID();
      const gender = str(input, "gender").toUpperCase();
      const r = await api.createCustomVoice({
        audio: file,
        name: str(input, "name").slice(0, 100) || undefined,
        gender: gender || undefined,
        source: str(input, "source").toUpperCase() === "RECORDED" ? "RECORDED" : "UPLOADED",
        ignoreSoftWarnings: input.ignore_warnings === true || undefined,
        clientRequestId: requestId,
        consentConfirmed: true,
      });
      if (!r?.voice) {
        return done(
          `HeyReach didn't clone the voice yet because of warnings: ${warnings(r?.warnings) || "none given"}. If the user still wants it, call again with the same file_name, request_id "${requestId}" and ignore_warnings: true (asks them again).`,
        );
      }
      return done(`Cloned voice ${JSON.stringify(compact(r.voice))}. HeyReach may take a moment to get it READY; then give it to senders with action "set_sender_voice" (custom_voice_id).`);
    }
    case "upload_clip": {
      const file = await audio();
      if (typeof file === "string") return fail(file);
      const r = await api.uploadStaticClip({ audio: file, name: str(input, "name") || undefined, ignoreSoftWarnings: input.ignore_warnings === true || undefined });
      if (!r?.clipId) return done(`HeyReach didn't store the clip because of warnings: ${warnings(r?.warnings) || "none given"}. If the user still wants it, call again with ignore_warnings: true (asks them again).`);
      return done(
        `Uploaded the clip: staticClipId ${r.clipId}, ${Math.round((r.durationMs ?? 0) / 1000)} seconds${r.transcript ? `, transcript "${String(r.transcript).slice(0, 300)}"` : ""}. Use it in a campaign MESSAGE step as a version { type: "VOICE", voiceMode: "STATIC", staticClipId: ${r.clipId} }.`,
      );
    }
    case "delete_voice":
      await api.deleteCustomVoice(int(input, "voice_id")!);
      return done(`Deleted voice ${int(input, "voice_id")}; senders that used it have no voice now.`);
    case "set_sender_voice": {
      const pick = voicePick(input);
      await api.setSenderVoice(int(input, "account_id")!, pick);
      return done(`Sender ${int(input, "account_id")} now speaks with ${voiceWords(pick)}.`);
    }
    case "remove_sender_voice":
      await api.removeSenderVoice(int(input, "account_id")!);
      return done(`Sender ${int(input, "account_id")} has no voice now.`);
    case "set_sender_voices": {
      const list = voiceAssignments(input.assignments);
      await api.setSenderVoices(list);
      return done(`Set the voices of ${list.length} sender${list.length === 1 ? "" : "s"}.`);
    }
    case "refresh_elevenlabs":
      return done(`Re-synced the ElevenLabs library: ${JSON.stringify(compact(maskKeys(await api.refreshElevenLabs())))}`);
    default:
      return fail(`action must be one of: ${VOICE_ACTIONS.join(", ")}.`);
  }
}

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
    case "set_inbox_sync": {
      const mode = inboxMode(input);
      if (!mode) return fail('mode is "AllTime" or "HeyReachOnly".');
      await api.updateInboxSync(id, mode);
      return done(`Inbox sync of sender ${id} set to ${mode === "AllTime" ? "all conversations" : "only conversations HeyReach started"}. It applies from the next time the sender connects.`);
    }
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
      // HeyReach needs the name and the seat limit every time: the one not being changed is read first
      const id = int(input, "workspace_id")!;
      let name = str(input, "name");
      let seats = int(input, "seats_limit");
      if (!name || !seats) {
        const current = await findWorkspace(api, id);
        if (!current) return fail(`Couldn't find workspace ${id} in your HeyReach organisation.`);
        name ||= String(current.workspaceName ?? current.name ?? "");
        seats ||= Number(asObject(current.seatsLimit).value ?? current.seatsLimit ?? 0) || undefined;
        if (!name || !seats) return fail(`Workspace ${id} has no ${name ? "seat limit" : "name"} HeyReach told Baba about: give both name and seats_limit.`);
      }
      await api.updateWorkspace(id, { workspaceName: name, seatsLimit: seats });
      return done(`Workspace ${id} updated: name "${name}", up to ${seats} seats.`);
    }
    case "create_api_key": {
      // The answer is { key, previousKeyStatus }: the key itself never goes into the chat
      const id = int(input, "workspace_id")!;
      const type = str(input, "key_type").toUpperCase() || "PUBLIC";
      const r = await api.createApiKey(id, type);
      const before = typeof r?.previousKeyStatus === "string" ? ` HeyReach says about the ${type} key it had before: ${r.previousKeyStatus.slice(0, 100)}.` : "";
      return done(`Created a ${type} API key for workspace ${id}. The key isn't shown here (it's a secret): copy it from that workspace in HeyReach.${before}`);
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

// ---- "Baba noticed": unread replies ----

const unreadCache = new Map<string, { checkedAt: number; value: { keys: string[]; at: string } | null }>();

/**
 * Unread HeyReach conversations, for the "Baba noticed" cards: one key per conversation and its
 * latest message, so a new message in the same conversation counts again. Null when HeyReach isn't
 * connected or didn't answer in time. Kept for 5 minutes so opening Ask Baba doesn't call HeyReach
 * every time.
 */
export async function heyreachUnreadReplies(workspaceId: string): Promise<{ keys: string[]; at: string } | null> {
  const cached = unreadCache.get(workspaceId);
  if (cached && Date.now() - cached.checkedAt < 5 * 60_000) return cached.value;
  let value: { keys: string[]; at: string } | null = null;
  try {
    const conn = await heyreachConnection(workspaceId);
    if (conn) {
      const page = await Promise.race([
        apiFor(conn.key).conversations({ offset: 0, limit: 50, filters: { seen: false } }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
      ]);
      const items = (Array.isArray(page.items) ? page.items : []) as Record<string, unknown>[];
      const when = (i: Record<string, unknown>) => String(i.lastMessageAt ?? i.lastMessageDate ?? i.updatedAt ?? "");
      const keys = items.map((i) => `${String(i.id ?? i.conversationId ?? "")}@${when(i)}`).filter((k) => !k.startsWith("@"));
      const newest = items.map(when).filter((t) => !Number.isNaN(Date.parse(t))).sort().pop();
      value = keys.length ? { keys, at: newest ?? new Date().toISOString() } : null;
    }
  } catch {
    value = null;
  }
  unreadCache.set(workspaceId, { checkedAt: Date.now(), value });
  return value;
}
