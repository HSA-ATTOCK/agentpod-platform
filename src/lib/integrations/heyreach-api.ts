/**
 * HeyReach public API client used by Baba's HeyReach connection (an API key made in
 * HeyReach → Settings → Integrations → Public API).
 *
 * Base URL https://api.heyreach.io/api/public, key in the X-API-KEY header, 300 requests a minute.
 * Endpoints, methods and fields follow HeyReach's own n8n node and published clients of HeyReach's
 * public API collection (heyreach-cli, @superagnt/heyreach-outreach, outbound-sdk; read, not run).
 * Every endpoint they list is here: 84 workspace and organisation endpoints plus the voice reads.
 * Lists are paged with offset/limit (max 100, lead lists 1000) and come back as { totalCount, items };
 * MyNetwork pages with pageNumber/pageSize; GetConversationsV3 with a cursor.
 *
 * The API can't delete a campaign or a list, edit a lead's name or job (only its custom fields), or
 * add a LinkedIn account (that needs the person's LinkedIn login in HeyReach itself).
 *
 * No "server-only" import: the unit tests drive this file with a fake HeyReach.
 */

export const HEYREACH_API = "https://api.heyreach.io/api/public";

export class HeyReachError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Options = { fetch?: typeof fetch; baseUrl?: string; retryWaitMs?: number };
type Query = Record<string, string | number | boolean | undefined>;
type Body = Record<string, unknown>;
export type Page<T = Record<string, unknown>> = { totalCount: number; items: T[] };

/** Step types documented for campaign sequences (HeyReach may accept others; those are passed on as they are). */
export const NODE_TYPES = [
  "CONNECTION_REQUEST",
  "MESSAGE",
  "INMAIL",
  "VIEW_PROFILE",
  "FOLLOW",
  "LIKE_POST",
  "CHECK_IS_CONNECTION",
  "CHECK_IS_OPEN_PROFILE",
  "FIND_EMAIL",
  "SEND_LEAD_TO_INSTANTLY",
  "SEND_LEAD_TO_SMARTLEAD",
  "SEND_LEAD_TO_BISON",
  "END",
];
export const WEBHOOK_EVENTS = [
  "CONNECTION_REQUEST_SENT",
  "CONNECTION_REQUEST_ACCEPTED",
  "MESSAGE_SENT",
  "MESSAGE_REPLY_RECEIVED",
  "INMAIL_SENT",
  "INMAIL_REPLY_RECEIVED",
  "EVERY_MESSAGE_REPLY_RECEIVED",
  "FOLLOW_SENT",
  "LIKED_POST",
  "VIEWED_PROFILE",
  "CAMPAIGN_COMPLETED",
  "LEAD_TAG_UPDATED",
  "VOICE_NOTE_RECEIVED",
];
export const TAG_COLORS = ["Blue", "Green", "Purple", "Pink", "Red", "Cyan", "Yellow", "Orange"];

/** HeyReach's error bodies: { errorMessage }, { message }, { errors: { field: [..] } } or plain text. */
export function errorText(status: number, text: string) {
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  const obj = (data && typeof data === "object" ? data : {}) as { errorMessage?: unknown; message?: unknown; error?: unknown; title?: unknown; errors?: unknown };
  const fields =
    obj.errors && typeof obj.errors === "object"
      ? Object.entries(obj.errors as Record<string, unknown>)
          .map(([field, list]) => `${field}: ${Array.isArray(list) ? list.join("; ") : String(list)}`)
          .slice(0, 5)
          .join(". ")
      : "";
  const message = [obj.errorMessage, obj.message, obj.error, obj.title].find((v) => typeof v === "string" && v.trim()) as string | undefined;
  const said = fields || message || (data === null ? text.trim().slice(0, 300) : "");
  if (status === 401) return "HeyReach didn't accept the API key (wrong, or deleted in HeyReach). Make a new one in HeyReach → Settings → Integrations → Public API and connect again.";
  if (status === 403) return `HeyReach refused this${said ? ` (${said})` : ""}. The key may not have access to it.`;
  if (status === 404) return `HeyReach couldn't find that${said ? ` (${said})` : ""}. Check the ID.`;
  if (status === 429) return "HeyReach's limit of 300 requests a minute was reached. Wait a minute and try again.";
  if (status >= 500) return `HeyReach had a problem on its side (error ${status})${said ? `: ${said}` : ""}. Try again in a minute.`;
  return said ? `HeyReach said: ${said}` : `HeyReach answered with error ${status}.`;
}

function caller(apiKey: string, options: Options) {
  const doFetch = options.fetch ?? fetch;
  const base = (options.baseUrl ?? HEYREACH_API).replace(/\/+$/, "");
  const wait = options.retryWaitMs ?? 1500;

  /** `retry`: only for calls that change nothing, so a retried send can never go out twice. */
  async function call<T>(method: string, path: string, opts: { query?: Query; body?: Body; retry?: boolean } = {}): Promise<T> {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(opts.query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value));
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await doFetch(url.toString(), {
          method,
          headers: { "X-API-KEY": apiKey, Accept: "application/json", ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }) },
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: AbortSignal.timeout(45_000),
        });
      } catch (error) {
        if (opts.retry && attempt === 0) {
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        throw new HeyReachError(`Couldn't reach HeyReach: ${error instanceof Error ? error.message : "no answer"}.`, 0);
      }
      const text = await response.text();
      if (!response.ok) {
        if (opts.retry && attempt === 0 && (response.status === 429 || response.status >= 500)) {
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        throw new HeyReachError(errorText(response.status, text), response.status);
      }
      if (!text) return { success: true } as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        return { data: text } as T;
      }
    }
  }

  const read = <T>(method: string, path: string, opts: { query?: Query; body?: Body } = {}) => call<T>(method, path, { ...opts, retry: true });

  /** A multipart upload (audio files). Never retried: HeyReach's own request id makes a resend safe, not us. */
  async function upload<T>(path: string, form: FormData, query: Query = {}): Promise<T> {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    let response: Response;
    try {
      response = await doFetch(url.toString(), { method: "POST", headers: { "X-API-KEY": apiKey, Accept: "application/json" }, body: form, signal: AbortSignal.timeout(120_000) });
    } catch (error) {
      throw new HeyReachError(`Couldn't reach HeyReach: ${error instanceof Error ? error.message : "no answer"}.`, 0);
    }
    const text = await response.text();
    if (!response.ok) throw new HeyReachError(errorText(response.status, text), response.status);
    try {
      return (text ? JSON.parse(text) : { success: true }) as T;
    } catch {
      return { data: text } as T;
    }
  }

  /** A file HeyReach sends back as it is (voice message audio). */
  async function binary(path: string): Promise<{ bytes: Uint8Array; contentType: string }> {
    let response: Response;
    try {
      response = await doFetch(base + path, { headers: { "X-API-KEY": apiKey }, signal: AbortSignal.timeout(60_000) });
    } catch (error) {
      throw new HeyReachError(`Couldn't reach HeyReach: ${error instanceof Error ? error.message : "no answer"}.`, 0);
    }
    if (!response.ok) throw new HeyReachError(errorText(response.status, await response.text()), response.status);
    return { bytes: new Uint8Array(await response.arrayBuffer()), contentType: response.headers.get("content-type") || "audio/mp4" };
  }

  return { call, read, upload, binary };
}

/** An audio file for HeyReach: its bytes, file name and type (e.g. audio/mpeg). */
export type Audio = { bytes: Uint8Array; fileName: string; contentType: string };
export const AUDIO_TYPES = ["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/ogg", "audio/webm", "audio/aac", "audio/flac"];
/** The audio type HeyReach wants, from the file's own type or else its name (.mp3, .m4a, …). */
export function audioType(fileName: string, given?: string | null) {
  if (given && AUDIO_TYPES.includes(given.toLowerCase())) return given.toLowerCase();
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  const byExt: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", mp4: "audio/mp4", ogg: "audio/ogg", oga: "audio/ogg", webm: "audio/webm", weba: "audio/webm", aac: "audio/aac", flac: "audio/flac" };
  return byExt[ext] ?? null;
}
const audioPart = (audio: Audio) => new Blob([audio.bytes as BlobPart], { type: audio.contentType });
/** Exactly one of these picks a voice for a sender. */
export type VoicePick = { predefinedVoiceId?: number; customVoiceId?: number; elevenLabsVoiceId?: string };
export type CustomProxy = { host: string; port: number; username: string; password: string };
/** How far back HeyReach syncs a sender's inbox: everything, or only conversations HeyReach started. */
export const INBOX_MODES = ["AllTime", "HeyReachOnly"];

const page = (offset?: number, limit?: number, max = 100) => ({ offset: Math.max(0, Math.floor(offset ?? 0)), limit: Math.min(max, Math.max(1, Math.floor(limit ?? Math.min(max, 50)))) });
const seg = (v: string | number) => encodeURIComponent(String(v));
type Counts = { addedLeadsCount?: number; updatedLeadsCount?: number; failedLeadsCount?: number };
type Pair = { linkedInAccountId?: number; lead: LeadIn };

/** The older add-leads endpoints answer just a number (how many were added). */
const asCounts = (r: Counts | number): Counts => (typeof r === "number" ? { addedLeadsCount: r } : r);

/** True when HeyReach answered "not found" for the endpoint itself (used to fall back to an older version). */
const missing = (error: unknown) => error instanceof HeyReachError && error.status === 404;

export function createHeyReachApi(apiKey: string, options: Options = {}) {
  const { call, read, upload, binary } = caller(apiKey, options);

  return {
    // ---- Account ----
    checkKey: () => read<unknown>("GET", "/auth/CheckApiKey"),
    accounts: (p: { offset?: number; limit?: number; keyword?: string } = {}) => read<Page>("POST", "/li_account/GetAll", { body: { ...page(p.offset, p.limit), ...(p.keyword ? { keyword: p.keyword } : {}) } }),
    account: (accountId: number) => read<Record<string, unknown>>("GET", "/li_account/GetById", { query: { accountId } }),
    accountStatus: (accountId: number) => read<Record<string, unknown>>("GET", `/li_account/GetAccountStatus/${seg(accountId)}`),
    proxyCountries: () => read<unknown>("GET", "/li_account/GetProxyCountries"),
    reconnectAccount: (accountId: number) => call<unknown>("POST", "/li_account/Reconnect", { body: { accountId } }),
    reloginSalesNavigator: (accountId: number) => call<unknown>("POST", "/li_account/ReloginSalesNavigator", { body: { accountId } }),
    reloginRecruiter: (accountId: number) => call<unknown>("POST", "/li_account/ReloginRecruiter", { body: { accountId } }),
    resyncAccount: (accountId: number) => call<unknown>("POST", "/li_account/Resync", { body: { accountId } }),
    updateProxy: (accountId: number, proxyCountryCode: string) => call<unknown>("POST", "/li_account/UpdateProxy", { body: { accountId, proxyCountryCode } }),
    /** The person's own proxy (its password comes from the secure form only). */
    updateProxyCustom: (accountId: number, customProxy: CustomProxy) => call<unknown>("POST", "/li_account/UpdateProxy", { body: { accountId, customProxy } }),
    updateInboxSync: (accountId: number, inboxScrapeMode: string) => call<unknown>("POST", "/li_account/UpdateInboxConfiguration", { body: { accountId, inboxScrapeMode } }),
    /** force: take it out of running campaigns first (a query parameter, as HeyReach documents it). */
    removeAccount: (accountId: number, force?: boolean) => call<unknown>("DELETE", `/li_account/RemoveAccount/${seg(accountId)}`, { query: { force } }),
    /** The sender's proxy. A custom proxy comes back with its password: callers hide it. */
    accountProxy: (accountId: number) => read<Record<string, unknown>>("GET", `/li_account/GetAccountProxy/${seg(accountId)}`),
    // Logging a LinkedIn account in. These take the person's LinkedIn password or session cookies, so they're
    // only ever called from the secure form (the server route), never from a tool the AI can use.
    connectAccount: (p: { username: string; password: string; twoFactorAuthKey?: string; proxyCountryCode?: string; customProxy?: CustomProxy; inboxScrapeMode?: string }) =>
      call<{ linkedInAccountId?: string | number }>("POST", "/li_account/Connect", { body: clean(p) }),
    connectWithCookies: (p: { cookies: { name: string; value: string; domain: string; path: string }[]; proxyCountryCode?: string; customProxy?: CustomProxy; inboxScrapeMode?: string; userAgent?: string }) =>
      call<{ linkedInAccountId?: string | number }>("POST", "/li_account/ConnectWithCookies", { body: clean(p) }),
    /** The code LinkedIn sent while logging in (HeyReach answers 409 when the account isn't waiting for one). */
    submitPin: (accountId: number, pin: string) => call<unknown>("POST", "/li_account/SubmitPin", { body: { accountId, pin } }),

    // ---- Campaigns ----
    campaigns: (p: { offset?: number; limit?: number; keyword?: string; statuses?: string[]; accountIds?: number[] } = {}) =>
      read<Page>("POST", "/campaign/GetAll", {
        body: { ...page(p.offset, p.limit), ...(p.keyword ? { keyword: p.keyword } : {}), ...(p.statuses?.length ? { statuses: p.statuses } : {}), ...(p.accountIds?.length ? { accountIds: p.accountIds } : {}) },
      }),
    campaign: (campaignId: number) => read<Record<string, unknown>>("GET", "/campaign/GetById", { query: { campaignId } }),
    campaignSequence: (campaignId: number) => read<Record<string, unknown>>("GET", "/campaign/GetCampaignSequence", { query: { campaignId } }),
    /** The sequence with every message version in full (voice versions too); empty when there's none. */
    campaignSequenceV2: (campaignId: number) => read<Record<string, unknown>>("GET", "/campaign/GetCampaignSequenceV2", { query: { campaignId } }),
    campaignLeads: (p: { campaignId: number; offset?: number; limit?: number; timeFrom?: string; timeTo?: string; timeFilter?: string }) =>
      read<Page>("POST", "/campaign/GetLeadsFromCampaign", {
        body: { campaignId: p.campaignId, ...page(p.offset, p.limit), ...(p.timeFrom ? { timeFrom: p.timeFrom } : {}), ...(p.timeTo ? { timeTo: p.timeTo } : {}), ...(p.timeFilter ? { timeFilter: p.timeFilter } : {}) },
      }),
    campaignsForLead: (p: { email?: string; linkedinId?: string; profileUrl?: string; offset?: number; limit?: number }) =>
      read<Page>("POST", "/campaign/GetCampaignsForLead", { body: { ...page(p.offset, p.limit), ...lead(p) } }),
    startCampaign: (campaignId: number) => call<unknown>("POST", "/campaign/StartCampaign", { query: { campaignId } }),
    pauseCampaign: (campaignId: number) => call<unknown>("POST", "/campaign/Pause", { query: { campaignId } }),
    resumeCampaign: (campaignId: number) => call<unknown>("POST", "/campaign/Resume", { query: { campaignId } }),
    createCampaign: (body: CampaignCreate) => call<{ campaignId?: number }>("POST", "/campaign/Create", { body }),
    updateSettings: (body: CampaignSettings & { campaignId: number }) => call<unknown>("POST", "/campaign/UpdateSettings", { body }),
    updateSequence: (campaignId: number, sequence: unknown) => call<unknown>("POST", "/campaign/UpdateSequence", { body: { campaignId, sequence } }),
    /** Version 2 of Create / UpdateSequence: MESSAGE steps carry `messageVersions` (text and voice). Needed for voice steps. */
    createCampaignV2: (body: CampaignCreate) => call<{ campaignId?: number }>("POST", "/campaign/CreateV2", { body }),
    /** Replaces the whole sequence: message versions left out are deleted (read it with campaignSequenceV2 first). */
    updateSequenceV2: (campaignId: number, sequence: unknown) => call<unknown>("POST", "/campaign/UpdateSequenceV2", { body: { campaignId, sequence } }),
    updateSchedule: (campaignId: number, schedule: unknown) => call<unknown>("POST", "/campaign/UpdateSchedule", { body: { campaignId, schedule } }),
    updateAccounts: (campaignId: number, linkedInAccountIds: number[]) => call<unknown>("POST", "/campaign/UpdateAccounts", { body: { campaignId, linkedInAccountIds } }),
    addCampaignAccounts: (campaignId: number, linkedInAccountIds: number[]) => call<unknown>("POST", "/campaign/AddLinkedInAccountsToCampaign", { body: { campaignId, linkedInAccountIds } }),
    removeCampaignAccounts: (campaignId: number, linkedInAccountIds: number[]) => call<unknown>("POST", "/campaign/RemoveLinkedInAccountsFromCampaign", { body: { campaignId, linkedInAccountIds } }),
    /** A new draft campaign with the sequence and schedule of another one. (HeyReach spells the senders field with three c's.) */
    createFromTemplate: (p: CampaignSettings & { campaignIdForTemplate: number; linkedInAccountIds: number[] }) => {
      const { linkedInAccountIds, ...rest } = p;
      // HeyReach requires these three; the two blacklist switches only exist on CreateV2, so they're left out here
      const settings: Partial<typeof rest> = { ...rest };
      delete settings.excludeFromLeadBlacklist;
      delete settings.excludeFromCompanyBlacklist;
      return call<{ campaignId?: number }>("POST", "/campaign/CreateCampaignFromTemplate", {
        body: {
          excludeContactedFromOtherCampaigns: false,
          excludeHasOtherAccConversations: false,
          excludeContactedFromSenderInOtherCampaign: false,
          ...settings,
          linkedInAcccountIdsForCampaign: linkedInAccountIds,
        },
      });
    },
    /** Uses AddLeadsToCampaignV2; if this HeyReach doesn't have it, the older AddLeadsToCampaign. */
    addLeadsToCampaign: async (p: { campaignId: number; accountLeadPairs: Pair[]; resumeFinishedCampaign?: boolean; resumePausedCampaign?: boolean }) => {
      try {
        return await call<Counts>("POST", "/campaign/AddLeadsToCampaignV2", { body: p });
      } catch (error) {
        if (!missing(error)) throw error;
        return asCounts(await call<Counts | number>("POST", "/campaign/AddLeadsToCampaign", { body: p }));
      }
    },
    stopLeadInCampaign: (p: { campaignId: number; leadMemberId?: string; leadUrl?: string }) => call<unknown>("POST", "/campaign/StopLeadInCampaign", { body: p }),
    /** Field name → value; an empty value deletes the field. The lead is its LinkedIn member id or profile URL. */
    updateCampaignLeadFields: (campaignId: number, leadMemberIdOrUrl: string, customFields: Record<string, string | null>) =>
      call<unknown>("PATCH", `/campaign/UpdateLeadCustomFields/campaigns/${seg(campaignId)}/leads/custom-fields`, { body: { leadMemberIdOrUrl, customFields } }),

    // ---- Inbox ----
    conversations: (p: { offset?: number; limit?: number; filters?: Body } = {}) => read<Page>("POST", "/inbox/GetConversationsV2", { body: { ...page(p.offset, p.limit), filters: p.filters ?? {} } }),
    /** Newer listing paged by a cursor (works on big inboxes where deep offsets are refused); from/to bound the last message time. */
    conversationsV3: (p: { limit?: number; cursor?: string; from?: string; to?: string; filters?: Body } = {}) =>
      read<{ items?: unknown[]; nextCursor?: string | null }>("POST", "/inbox/GetConversationsV3", { body: { limit: page(0, p.limit).limit, ...clean({ cursor: p.cursor, from: p.from, to: p.to }), filters: p.filters ?? {} } }),
    conversation: (accountId: number, conversationId: string) =>
      read<Record<string, unknown>>("GET", `/inbox/GetChatroom/${encodeURIComponent(String(accountId))}/${encodeURIComponent(conversationId)}`),
    /** The audio of a voice message (ids from the conversation: its sender, its id, and the message's messageId). */
    voiceMessageAudio: (accountId: number, conversationId: string, messageId: string) =>
      binary(`/inbox/GetVoiceMessageAudio/${seg(accountId)}/${seg(conversationId)}/${seg(messageId)}`),
    sendMessage: (p: { message: string; subject?: string; conversationId: string; linkedInAccountId: number }) => call<unknown>("POST", "/inbox/SendMessage", { body: p }),
    setSeen: (p: { conversationId: string; linkedInAccountId: number; seen: boolean }) => call<unknown>("POST", "/inbox/SetSeenStatus", { body: p }),

    // ---- Lists ----
    lists: (p: { offset?: number; limit?: number; keyword?: string; listType?: string; campaignIds?: number[] } = {}) =>
      read<Page>("POST", "/list/GetAll", {
        body: { ...page(p.offset, p.limit), ...(p.keyword ? { keyword: p.keyword } : {}), ...(p.listType ? { listType: p.listType } : {}), ...(p.campaignIds?.length ? { campaignIds: p.campaignIds } : {}) },
      }),
    list: (listId: number) => read<Record<string, unknown>>("GET", "/list/GetById", { query: { listId } }),
    listLeads: (p: { listId: number; offset?: number; limit?: number; keyword?: string; leadProfileUrl?: string; leadLinkedInId?: string; createdFrom?: string; createdTo?: string }) => {
      const { listId, offset, limit, ...rest } = p;
      return read<Page>("POST", "/list/GetLeadsFromList", { body: { listId, ...page(offset, limit, 1000), ...clean(rest) } });
    },
    listCompanies: (p: { listId: number; offset?: number; limit?: number; keyword?: string }) =>
      read<Page>("POST", "/list/GetCompaniesFromList", { body: { listId: p.listId, ...page(p.offset, p.limit, 1000), ...(p.keyword ? { keyword: p.keyword } : {}) } }),
    listsForLead: (p: { email?: string; linkedinId?: string; profileUrl?: string; offset?: number; limit?: number }) => read<Page>("POST", "/list/GetListsForLead", { body: { ...page(p.offset, p.limit), ...lead(p) } }),
    createList: (name: string, type: "USER_LIST" | "COMPANY_LIST" = "USER_LIST") => call<Record<string, unknown>>("POST", "/list/CreateEmptyList", { body: { name, type } }),
    /** Uses AddLeadsToListV2; if this HeyReach doesn't have it, the older AddLeadsToList. */
    addLeadsToList: async (listId: number, leads: LeadIn[]) => {
      try {
        return await call<Counts>("POST", "/list/AddLeadsToListV2", { body: { listId, leads } });
      } catch (error) {
        if (!missing(error)) throw error;
        return asCounts(await call<Counts | number>("POST", "/list/AddLeadsToList", { body: { listId, leads } }));
      }
    },
    updateListLeadFields: (listId: number, leadMemberIdOrUrl: string, customFields: Record<string, string | null>) =>
      call<unknown>("PATCH", `/list/UpdateLeadCustomFields/lists/${seg(listId)}/leads/custom-fields`, { body: { leadMemberIdOrUrl, customFields } }),
    deleteListLeads: (listId: number, leadMemberIds: string[]) => call<unknown>("DELETE", "/list/DeleteLeadsFromList", { body: { listId, leadMemberIds } }),
    deleteListLeadsByUrl: (listId: number, profileUrls: string[]) => call<unknown>("DELETE", "/list/DeleteLeadsFromListByProfileUrl", { body: { listId, profileUrls } }),

    // ---- Leads and tags ----
    lead: (profileUrl: string) => read<Record<string, unknown>>("POST", "/lead/GetLead", { body: { profileUrl } }),
    leadTags: (profileUrl: string) => read<unknown>("POST", "/lead/GetTags", { body: { profileUrl } }),
    addTags: (p: { tags: string[]; leadProfileUrl?: string; leadLinkedInId?: string; createTagIfNotExisting?: boolean }) =>
      call<unknown>("POST", "/lead/AddTags", { body: { createTagIfNotExisting: true, ...clean(p) } }),
    replaceTags: (p: { tags: string[]; leadProfileUrl?: string; leadLinkedInId?: string; createTagIfNotExisting?: boolean }) =>
      call<unknown>("POST", "/lead/ReplaceTags", { body: { createTagIfNotExisting: true, ...clean(p) } }),
    createTags: (tags: { displayName: string; color: string }[]) => call<unknown>("POST", "/lead_tags/CreateTags", { body: { tags } }),

    // ---- Stats and network ----
    stats: (p: { startDate: string; endDate: string; accountIds?: number[]; campaignIds?: number[] }) =>
      read<Record<string, unknown>>("POST", "/stats/GetOverallStats", { body: { startDate: p.startDate, endDate: p.endDate, accountIds: p.accountIds ?? [], campaignIds: p.campaignIds ?? [] } }),
    /** The same counts, one row per campaign (deleted campaigns included). */
    statsByCampaign: (p: { startDate: string; endDate: string; accountIds?: number[]; campaignIds?: number[] }) =>
      read<unknown>("POST", "/stats/GetOverallStatsByCampaign", { body: { startDate: p.startDate, endDate: p.endDate, accountIds: p.accountIds ?? [], campaignIds: p.campaignIds ?? [] } }),
    /** pageNumber starts at 0 (HeyReach's own example asks for page 0 first). */
    network: (p: { senderId: number; pageNumber?: number; pageSize?: number }) =>
      read<Record<string, unknown>>("POST", "/MyNetwork/GetMyNetworkForSender", { body: { senderId: p.senderId, pageNumber: Math.max(0, Math.floor(p.pageNumber ?? 0)), pageSize: Math.min(100, Math.max(1, Math.floor(p.pageSize ?? 50))) } }),
    isConnection: (p: { senderAccountId: number; leadProfileUrl?: string; leadLinkedInId?: string }) => read<unknown>("POST", "/MyNetwork/IsConnection", { body: clean(p) }),

    // ---- Webhooks ----
    // Custom headers can hold a secret, so Baba never asks for them back (includeCustomHeaders stays off).
    webhooks: (p: { offset?: number; limit?: number } = {}) => read<Page>("POST", "/webhooks/GetAllWebhooks", { body: page(p.offset, p.limit) }),
    webhook: (webhookId: number) => read<Record<string, unknown>>("GET", "/webhooks/GetWebhookById", { query: { webhookId } }),
    createWebhook: (p: { webhookName: string; webhookUrl: string; eventType: string; campaignIds?: number[]; customHeaders?: Header[] }) => call<unknown>("POST", "/webhooks/CreateWebhook", { body: clean(p) }),
    updateWebhook: (webhookId: number, p: { webhookName?: string; webhookUrl?: string; eventType?: string; campaignIds?: number[]; isActive?: boolean; customHeaders?: Header[] }) =>
      call<unknown>("PATCH", "/webhooks/UpdateWebhook", { query: { webhookId }, body: clean(p) }),
    deleteWebhook: (webhookId: number) => call<unknown>("DELETE", "/webhooks/DeleteWebhook", { query: { webhookId } }),

    // ---- Blacklist (people and companies no campaign may contact) ----
    blacklistedLeads: (p: { offset?: number; limit?: number; search?: string; matchingStatus?: string } = {}) =>
      read<Page>("POST", "/blacklist/GetLeads", { body: { ...page(p.offset, p.limit), ...clean({ search: p.search, matchingStatus: p.matchingStatus }) } }),
    blacklistedCompanies: (p: { offset?: number; limit?: number; search?: string; matchingStatus?: string } = {}) =>
      read<Page>("POST", "/blacklist/GetCompanies", { body: { ...page(p.offset, p.limit), ...clean({ search: p.search, matchingStatus: p.matchingStatus }) } }),
    /** 1–100 people, each with at least one of profileUrl, email, linkedInProfileId, fullName. */
    blacklistLeads: (leads: BlockedLead[]) => call<BlacklistAdded>("POST", "/blacklist/AddLeads", { body: { leads } }),
    /** 1–100 companies, each with url (its LinkedIn page), name, or both. */
    blacklistCompanies: (companies: { url?: string; name?: string }[]) => call<BlacklistAdded>("POST", "/blacklist/AddCompanies", { body: { companies } }),
    unblacklistLeads: (ids: number[]) => call<unknown>("POST", "/blacklist/RemoveLeads", { body: { ids } }),
    unblacklistCompanies: (ids: number[]) => call<unknown>("POST", "/blacklist/RemoveCompanies", { body: { ids } }),

    // ---- Email lookup (HeyReach looks for a lead's email; may use HeyReach credits) ----
    enrichEmail: (p: { profileUrl?: string; leadMemberId?: string }) => call<Record<string, unknown>>("POST", "/enrichment/enrich-email", { body: clean(p) }),
    enrichEmailJob: (jobId: number) => read<Record<string, unknown>>("GET", `/enrichment/enrich-email/check-job/${seg(jobId)}`),

    // ---- Voice: cloned and predefined voices, recorded clips, which voice each sender uses, ElevenLabs ----
    /**
     * Clones a voice from a 15–30 second sample. consentConfirmed: the person whose voice it is agreed.
     * One clientRequestId per recording: resending the same one (after warnings or a timeout) never makes a second voice.
     */
    createCustomVoice: (p: { audio: Audio; name?: string; gender?: string; source?: string; ignoreSoftWarnings?: boolean; clientRequestId: string; consentConfirmed: boolean }) => {
      const form = new FormData();
      form.append("file", audioPart(p.audio), p.audio.fileName);
      for (const [k, v] of Object.entries(clean({ name: p.name, gender: p.gender, source: p.source, ignoreSoftWarnings: p.ignoreSoftWarnings, clientRequestId: p.clientRequestId, consentConfirmed: p.consentConfirmed })))
        form.append(k, String(v));
      return upload<{ voice?: Record<string, unknown> | null; warnings?: { code: string; message: string }[] }>("/voice/CreateCustomVoice", form);
    },
    /** Your own recording (up to 50 seconds) for a STATIC voice step; returns its clipId. Never clones a voice. */
    uploadStaticClip: (p: { audio: Audio; name?: string; ignoreSoftWarnings?: boolean }) => {
      const form = new FormData();
      form.append("file", audioPart(p.audio), p.audio.fileName);
      if (p.name) form.append("name", p.name);
      return upload<{ clipId?: number | null; durationMs?: number; transcript?: string | null; transcriptStatus?: string; warnings?: { code: string; message: string }[] }>("/voice/UploadStaticClip", form, {
        ignoreSoftWarnings: p.ignoreSoftWarnings || undefined,
      });
    },
    deleteCustomVoice: (voiceId: number) => call<unknown>("DELETE", `/voice/DeleteCustomVoice/${seg(voiceId)}`),
    setSenderVoice: (accountId: number, pick: VoicePick) => call<unknown>("PUT", `/voice/SetSenderVoice/${seg(accountId)}`, { body: clean(pick) }),
    removeSenderVoice: (accountId: number) => call<unknown>("DELETE", `/voice/RemoveSenderVoice/${seg(accountId)}`),
    /** Voices for many senders at once; all or nothing. */
    setSenderVoices: (assignments: (VoicePick & { accountId: number; genderOverride?: string })[]) =>
      call<unknown>("POST", "/voice/BulkCommit", { body: { assignments: assignments.map((a) => clean(a)) } }),
    refreshElevenLabs: () => call<unknown>("POST", "/voice/RefreshElevenLabsLibrary"),
    voices: (gender?: string) => read<unknown>("GET", "/voice/GetVoices", { query: { gender: gender || undefined } }),
    voiceUsage: (id: number, kind?: string) => read<unknown>("GET", `/voice/GetVoiceUsage/${seg(id)}`, { query: { kind: kind || undefined } }),
    senderVoice: (accountId: number) => read<unknown>("GET", `/voice/GetSenderVoice/${seg(accountId)}`),
    voiceClips: (p: { offset?: number; limit?: number } = {}) => read<unknown>("GET", "/voice/GetStaticClips", { query: page(p.offset, p.limit) }),
    voiceClip: (clipId: number) => read<unknown>("GET", `/voice/GetStaticClip/${seg(clipId)}`),
    /** Whether ElevenLabs is connected (HeyReach never returns the ElevenLabs key itself, only its last 4 characters). */
    elevenLabs: () => read<unknown>("GET", "/voice/GetElevenLabsConnection"),
    elevenLabsVoices: (p: { offset?: number; limit?: number; search?: string } = {}) =>
      read<unknown>("GET", "/voice/GetElevenLabsVoices", { query: { ...page(p.offset, p.limit, 500), search: p.search || undefined } }),
  };
}

export type HeyReachApi = ReturnType<typeof createHeyReachApi>;

/**
 * HeyReach's organisation (agency) API. It takes a different key: the organisation API key, made by an
 * organisation admin in HeyReach. Same base address and X-API-KEY header.
 *
 * API keys this API creates or lists are secrets: the server masks them before anything reaches the AI.
 */
export function createHeyReachOrgApi(apiKey: string, options: Options = {}) {
  const { call, read } = caller(apiKey, options);
  const users = (p: { offset?: number; limit?: number; role?: string; invitationStatus?: string[] }) => ({ ...page(p.offset, p.limit), ...clean({ role: p.role, invitationStatus: p.invitationStatus }) });
  return {
    workspaces: (p: { offset?: number; limit?: number } = {}) => {
      const { offset, limit } = page(p.offset, p.limit);
      return read<Page>("GET", "/management/organizations/workspaces", { query: { Offset: offset, Limit: limit } });
    },
    createWorkspace: (workspaceName: string, seatsLimit?: number) => call<Record<string, unknown>>("POST", "/management/organizations/workspaces", { body: clean({ workspaceName, seatsLimit }) }),
    /** HeyReach needs both the name and the seat limit every time (callers fill in the current ones). */
    updateWorkspace: (workspaceId: number, p: { workspaceName: string; seatsLimit: number }) =>
      call<unknown>("PATCH", `/management/organizations/workspaces/${seg(workspaceId)}`, { body: { workspaceName: p.workspaceName, seatsLimit: { value: p.seatsLimit } } }),
    apiKeys: (workspaceId: number) => read<unknown>("GET", `/management/organizations/api-keys/workspaces/${seg(workspaceId)}`),
    /** Answers { apiKeys: { publicApi, n8N, make, zapier, mcp } }: every value is a secret. */
    /** Types: PUBLIC, N8N, MAKE, ZAPIER, MCP. Answers { key, previousKeyStatus }: the key never goes to the AI. */
    createApiKey: (workspaceId: number, apiKeyType: string) => call<{ key?: string; previousKeyStatus?: string }>("POST", `/management/organizations/api-keys/workspaces/${seg(workspaceId)}`, { body: { apiKeyType } }),
    users: (p: { offset?: number; limit?: number; role?: string; invitationStatus?: string[] } = {}) => read<Page>("POST", "/management/organizations/users", { body: users(p) }),
    user: (userId: number) => read<Record<string, unknown>>("GET", `/management/organizations/users/${seg(userId)}`),
    workspaceUsers: (workspaceId: number, p: { offset?: number; limit?: number; role?: string; invitationStatus?: string[] } = {}) =>
      read<Page>("POST", `/management/organizations/users/workspaces/${seg(workspaceId)}`, { body: users(p) }),
    /** Invitations come back as links (HeyReach sends no email). */
    inviteAdmins: (inviterEmail: string, emails: string[]) => call<unknown>("POST", "/management/organizations/users/invite/admins", { body: { inviterEmail, emails } }),
    inviteManagers: (inviterEmail: string, emails: string[], workspaceIds: number[]) =>
      call<unknown>("POST", "/management/organizations/users/invite/managers", { body: { inviterEmail, emails, workspaceIds } }),
    /** HeyReach wants all 14 permission switches: the ones not given are sent as false. */
    inviteMembers: (inviterEmail: string, emails: string[], workspaceIds: number[], permissions: Record<string, boolean>) =>
      call<unknown>("POST", "/management/organizations/users/invite/members", {
        body: { inviterEmail, emails, workspaceIds, permissions: Object.fromEntries(MEMBER_PERMISSIONS.map((k) => [k, permissions[k] === true])) },
      }),
    linkedInAccounts: (p: { offset?: number; limit?: number; keyword?: string; workspaceIds?: number[] } = {}) =>
      read<Page>("POST", "/management/organizations/linkedin-accounts", { body: { ...page(p.offset, p.limit), ...clean({ keyword: p.keyword, workspaceIds: p.workspaceIds }) } }),
    deleteLinkedInAccount: (linkedInAccountId: number, forceDelete?: boolean) =>
      call<unknown>("DELETE", `/management/organizations/linkedin-accounts/${seg(linkedInAccountId)}`, { query: { forceDelete } }),
    moveLinkedInAccount: (linkedInAccountId: number, workspaceId: number) =>
      call<unknown>("POST", "/management/organizations/linkedin-accounts/MoveToWorkspace", { body: { linkedInAccountId, workspaceId } }),
  };
}

export type HeyReachOrgApi = ReturnType<typeof createHeyReachOrgApi>;

/** What a workspace member may do (InviteMembers' permission switches). */
export const MEMBER_PERMISSIONS = [
  "viewLinkedInSenders",
  "manageLinkedInSendersSettings",
  "viewLeadLists",
  "importEditManageLeadLists",
  "viewMyNetwork",
  "viewCampaigns",
  "editManageCampaigns",
  "viewLinkedInSenderInboxes",
  "replyFromLinkedInSenderInboxes",
  "viewIntegrations",
  "manageIntegrations",
  "exportDataToCRMs",
  "viewNotifications",
  "manageNotifications",
];
/** How a blacklist entry resolved (the blacklist reads' matchingStatus filter). */
export const MATCHING_STATUSES = ["Matching", "Matched", "NotFound", "BroadMatch"];

export type Header = { name: string; value: string };
/** linkedInProfileId: the member id HeyReach already holds for a lead (GetLead's linkedin_id). */
export type BlockedLead = { profileUrl?: string; email?: string; linkedInProfileId?: string; fullName?: string };
/** HeyReach answers 200 even when some entries didn't land: validationErrors says which, and why. */
export type BlacklistAdded = { added?: number; duplicates?: string[]; validationErrors?: string[]; entries?: { inputIndex: number; id: number; created: boolean }[] };

/** Header names that usually carry a secret. Those are added in HeyReach by the person, never through chat. */
export const SECRET_HEADER = /auth|token|key|secret|pass|cookie|signature|session|credential|bearer/i;

/**
 * Hides API keys in organisation API answers before anything reaches the AI: text under a key-like
 * field name becomes "••••" plus its last 4 characters. `strict` (used for the API-key endpoints, whose
 * exact answer shape isn't documented) also hides any long key-looking text under any field name.
 */
export function maskKeys(value: unknown, strict = false, depth = 0): unknown {
  if (depth > 10) return "[hidden]";
  const looksLikeKey = (s: string) => /^[A-Za-z0-9_\-+/=.]{20,}$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s);
  if (Array.isArray(value)) return value.map((v) => maskKeys(v, strict, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const keyLike = /key|token|secret/i.test(k) && !/type|id$|ids$|name|word|count|created|date|time|status/i.test(k);
      if (typeof v === "string" && (keyLike || (strict && looksLikeKey(v)))) out[k] = v.length > 8 ? `••••${v.slice(-4)}` : "[hidden]";
      else out[k] = maskKeys(v, strict, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && (strict || depth === 0) && looksLikeKey(value)) return `••••${value.slice(-4)}`;
  return value;
}

/** A lead as HeyReach takes it (AddLeadsToCampaignV2 and AddLeadsToListV2). */
export type LeadIn = {
  profileUrl: string;
  firstName?: string;
  lastName?: string;
  location?: string;
  summary?: string;
  companyName?: string;
  position?: string;
  about?: string;
  emailAddress?: string;
  customUserFields?: { name: string; value: string }[];
};

export type CampaignSettings = {
  name: string;
  linkedInUserListId: number;
  excludeListId?: number | null;
  excludeContactedFromOtherCampaigns?: boolean;
  excludeHasOtherAccConversations?: boolean;
  excludeContactedFromSenderInOtherCampaign?: boolean;
  excludeFromLeadBlacklist?: boolean;
  excludeFromCompanyBlacklist?: boolean;
};
export type CampaignCreate = CampaignSettings & { linkedInAccountIds: number[]; schedule?: unknown; sequence?: unknown };

function clean<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0))) as Partial<T>;
}

function lead(p: { email?: string; linkedinId?: string; profileUrl?: string }) {
  return clean({ email: p.email, linkedinId: p.linkedinId, profileUrl: p.profileUrl });
}

// ---- Pure helpers (tested) ----

/**
 * The leads Baba gives (snake_case, from chat or a list) in HeyReach's shape. Refuses leads without
 * a LinkedIn profile address, which HeyReach needs to find the person.
 */
export function readLeads(raw: unknown): { leads: LeadIn[]; problems: string[] } {
  const problems: string[] = [];
  const leads: LeadIn[] = [];
  if (!Array.isArray(raw) || !raw.length) return { leads, problems: ["Give at least one lead (each with profile_url, the LinkedIn profile address)."] };
  raw.slice(0, 1000).forEach((item, i) => {
    const r = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : undefined) || undefined;
    const profileUrl = linkedInUrl(s("profile_url") ?? s("profileUrl") ?? "");
    if (!profileUrl) {
      problems.push(`Lead ${i + 1}${s("first_name") ? ` (${s("first_name")})` : ""}: needs a LinkedIn profile address like https://www.linkedin.com/in/name.`);
      return;
    }
    const custom = r.custom_fields && typeof r.custom_fields === "object" && !Array.isArray(r.custom_fields) ? (r.custom_fields as Record<string, unknown>) : {};
    const customUserFields = Object.entries(custom)
      .filter(([name, value]) => /^[A-Za-z0-9_]{1,50}$/.test(name) && (typeof value === "string" || typeof value === "number"))
      .map(([name, value]) => ({ name, value: String(value).slice(0, 2000) }));
    leads.push(
      clean({
        profileUrl,
        firstName: s("first_name"),
        lastName: s("last_name"),
        companyName: s("company_name") ?? s("company"),
        position: s("position") ?? s("title"),
        emailAddress: s("email"),
        location: s("location"),
        summary: s("summary"),
        about: s("about"),
        customUserFields,
      }) as LeadIn,
    );
  });
  if (raw.length > 1000) problems.push(`Only the first 1000 of ${raw.length} leads are taken in one go.`);
  return { leads, problems };
}

/** A LinkedIn profile (or Sales Navigator) address, or "" when it isn't one. */
export function linkedInUrl(raw: string) {
  const value = raw.trim();
  if (!value) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return "";
    if (!/^\/(in|sales\/lead|sales\/people|pub)\/[^/]+/i.test(url.pathname)) return "";
    return `https://www.linkedin.com${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

const DELAY_UNITS = new Set(["HOUR", "DAY"]);

/**
 * Checks a campaign sequence (HeyReach's PublicSequenceNodeDto tree) before it's sent, and describes it
 * in plain words for the approval card. HeyReach's rules (UpdateSequence / UpdateSequenceV2):
 * - every path ends in END; every other step has a next step (unconditionalNode);
 * - only CONNECTION_REQUEST, CHECK_IS_CONNECTION, CHECK_IS_OPEN_PROFILE and FIND_EMAIL branch: they also need a
 *   "yes" path (conditionalNode);
 * - MESSAGE and INMAIL may have a "they replied" exit (conditionalNode), which must be END. Only the V2
 *   endpoints take that, like voice notes: `v2` says the sequence needs them;
 * - no other step may have a conditionalNode;
 * - actionDelayUnit is HOUR (the default) or DAY. HeyReach checks the rest (e.g. 3 hours after an action step).
 */
export function describeSequence(seq: unknown): { lines: string[]; problems: string[]; v2: boolean } {
  const lines: string[] = [];
  const problems: string[] = [];
  let voice = false;
  const BRANCHING = new Set(["CONNECTION_REQUEST", "CHECK_IS_CONNECTION", "CHECK_IS_OPEN_PROFILE", "FIND_EMAIL"]);
  const REPLY_EXIT = new Set(["MESSAGE", "INMAIL"]);
  const YES: Record<string, string> = { CONNECTION_REQUEST: "if accepted", CHECK_IS_CONNECTION: "if connected", CHECK_IS_OPEN_PROFILE: "if open profile", FIND_EMAIL: "if an email is found" };
  const NO: Record<string, string> = { CONNECTION_REQUEST: "if not accepted", CHECK_IS_CONNECTION: "if not connected", CHECK_IS_OPEN_PROFILE: "if not open profile", FIND_EMAIL: "if no email is found" };
  let count = 0;
  const walk = (node: unknown, depth: number, prefix: string, where: string) => {
    if (++count > 60) {
      if (count === 61) problems.push("The sequence is too big (over 60 steps).");
      return;
    }
    if (!node || typeof node !== "object") {
      problems.push(`${where}: missing step (every path has to end with an END step).`);
      return;
    }
    const n = node as Record<string, unknown>;
    const type = typeof n.nodeType === "string" ? n.nodeType.toUpperCase() : "";
    if (!/^[A-Z_]{2,40}$/.test(type)) {
      problems.push(`${where}: each step needs a nodeType, one of ${NODE_TYPES.join(", ")}.`);
      return;
    }
    const delay = Number(n.actionDelay ?? 0);
    const unit = typeof n.actionDelayUnit === "string" ? n.actionDelayUnit.toUpperCase() : "HOUR";
    if (!DELAY_UNITS.has(unit)) problems.push(`${where} (${type}): actionDelayUnit must be HOUR or DAY.`);
    if (!Number.isFinite(delay) || delay < 0 || delay > 100) problems.push(`${where} (${type}): actionDelay must be from 0 to 100.`);
    const wait = delay > 0 ? `after ${delay} ${unit === "DAY" ? "day" : "hour"}${delay === 1 ? "" : "s"}: ` : "";
    const payload = (n.payload && typeof n.payload === "object" ? n.payload : {}) as Record<string, unknown>;
    // A MESSAGE step in the newer (V2) form lists messageVersions: text versions and voice notes.
    const versions = type === "MESSAGE" && Array.isArray(payload.messageVersions) ? payload.messageVersions : null;
    if (versions) voice = true; // voice notes and message versions only go through the V2 endpoints
    const versionWords = versions ? checkVersions(versions, `${where} (MESSAGE)`, problems) : [];
    const messages = versions
      ? versions.filter((v) => v && typeof v === "object" && String((v as Record<string, unknown>).type ?? "TEXT").toUpperCase() === "TEXT").map((v) => String((v as Record<string, unknown>).message ?? ""))
      : Array.isArray(payload.messages)
        ? payload.messages.filter((m) => typeof m === "string")
        : [];
    const quote = messages.length ? ` "${(messages[0] as string).slice(0, 160)}${(messages[0] as string).length > 160 ? "…" : ""}"${messages.length > 1 ? ` (+${messages.length - 1} variation${messages.length > 2 ? "s" : ""})` : ""}` : "";
    const pad = "  ".repeat(depth);
    const words: Record<string, string> = {
      CONNECTION_REQUEST: `Connection request${messages.length && messages.some((m) => (m as string).trim()) ? ` with note${quote}` : " (no note)"}`,
      MESSAGE: versions ? `Message: ${versionWords.join("; ") || "(no versions)"}` : `Message${quote}`,
      INMAIL: `InMail${typeof payload.subject === "string" ? ` "${payload.subject.slice(0, 80)}"` : ""}${quote}`,
      LIKE_POST: "Like their latest post",
      VIEW_PROFILE: "View their profile",
      FOLLOW: "Follow them",
      CHECK_IS_CONNECTION: "Check: already connected?",
      CHECK_IS_OPEN_PROFILE: "Check: open profile?",
      SEND_LEAD_TO_INSTANTLY: "Send the lead to Instantly",
      SEND_LEAD_TO_SMARTLEAD: "Send the lead to Smartlead",
      SEND_LEAD_TO_BISON: "Send the lead to EmailBison",
      FIND_EMAIL: "Look up their email (can use HeyReach credits)",
      END: "End",
    };
    lines.push(`${pad}${prefix}${wait}${words[type] ?? `${type} (a step type Baba doesn't know; HeyReach checks it)`}`);
    if (type === "MESSAGE" && versions ? !versions.length : (type === "MESSAGE" || type === "INMAIL") && !messages.some((m) => (m as string).trim()))
      problems.push(`${where} (${type}): ${versions ? "payload.messageVersions needs at least one version" : "payload.messages needs the message text"}.`);
    if ((type === "MESSAGE" || type === "INMAIL" || type === "CONNECTION_REQUEST") && messages.some((m) => /\{[A-Za-z_]+\}|\{\{/.test(m as string)) && typeof payload.fallbackMessage !== "string") {
      problems.push(`${where} (${type}): uses personal fields like {FIRST_NAME}, so add payload.fallbackMessage (used when a field is empty).`);
    }
    if (type === "END") return;
    if (BRANCHING.has(type)) {
      walk(n.conditionalNode, depth + 1, `${YES[type]} → `, `${where} → ${YES[type]}`);
      walk(n.unconditionalNode, depth + 1, `${NO[type]} → `, `${where} → ${NO[type]}`);
      return;
    }
    if (n.conditionalNode) {
      const exit = n.conditionalNode as Record<string, unknown>;
      if (!REPLY_EXIT.has(type)) problems.push(`${where} (${type}): only CONNECTION_REQUEST, CHECK_IS_CONNECTION, CHECK_IS_OPEN_PROFILE and FIND_EMAIL take a conditionalNode; remove it.`);
      else if (typeof exit !== "object" || String(exit.nodeType ?? "").toUpperCase() !== "END") problems.push(`${where} (${type}): the "they replied" exit (conditionalNode) must be an END step.`);
      else {
        voice = true; // a reply exit only goes through the V2 endpoints
        lines.push(`${pad}  if they reply → End`);
      }
    }
    const replyExit = REPLY_EXIT.has(type) && Boolean(n.conditionalNode);
    walk(n.unconditionalNode, replyExit ? depth + 1 : depth, replyExit ? "if no reply → " : "then ", `${where} → ${replyExit ? "if no reply" : "next"}`);
  };
  walk(seq, 0, "", "Step 1");
  return { lines, problems, v2: voice };
}

/**
 * Checks a MESSAGE step's versions (HeyReach's rules for UpdateSequenceV2 / CreateV2) and describes each one.
 * TEXT: up to 8,000 characters. VOICE DYNAMIC: a script HeyReach speaks in the sender's voice, up to 800
 * characters and at least 3 words. VOICE STATIC: a recording uploaded first (staticClipId), no text.
 */
function checkVersions(versions: unknown[], where: string, problems: string[]) {
  return versions.slice(0, 20).map((raw, i) => {
    const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const type = String(v.type ?? "TEXT").toUpperCase();
    const mode = String(v.voiceMode ?? "DYNAMIC").toUpperCase();
    const text = typeof v.message === "string" ? v.message : "";
    const at = `${where} version ${i + 1}`;
    if (type === "TEXT") {
      if (!text.trim()) problems.push(`${at}: a TEXT version needs message.`);
      if (text.length > 8000) problems.push(`${at}: a text message is at most 8,000 characters.`);
      return `text "${text.slice(0, 120)}${text.length > 120 ? "…" : ""}"`;
    }
    if (type !== "VOICE") {
      problems.push(`${at}: type must be TEXT or VOICE.`);
      return type;
    }
    if (mode === "STATIC") {
      if (!Number.isInteger(Number(v.staticClipId)) || !v.staticClipId) problems.push(`${at}: a STATIC voice note needs staticClipId (upload the recording first: heyreach_voice action "upload_clip").`);
      if (text.trim()) problems.push(`${at}: a STATIC voice note has no message text (it plays the recording).`);
      return `voice note: recording ${v.staticClipId ?? "?"}`;
    }
    if (mode !== "DYNAMIC") problems.push(`${at}: voiceMode must be DYNAMIC (spoken from a script) or STATIC (a recording).`);
    if (text.length > 800) problems.push(`${at}: a spoken script is at most 800 characters.`);
    if (text.trim().split(/\s+/).filter(Boolean).length < 3) problems.push(`${at}: a spoken script needs at least 3 words.`);
    return `voice note spoken in the sender's voice: "${text.slice(0, 120)}${text.length > 120 ? "…" : ""}"`;
  });
}

/**
 * The V2 form of a sequence: MESSAGE steps written the older way (payload.messages) become text versions,
 * because V2 MESSAGE steps only take messageVersions. Other steps are unchanged.
 */
export function sequenceV2(seq: unknown): unknown {
  if (!seq || typeof seq !== "object") return seq;
  const n = { ...(seq as Record<string, unknown>) };
  if (String(n.nodeType ?? "").toUpperCase() === "MESSAGE" && n.payload && typeof n.payload === "object") {
    const { messages, ...rest } = n.payload as Record<string, unknown>;
    if (!Array.isArray(rest.messageVersions) && Array.isArray(messages)) {
      n.payload = { ...rest, messageVersions: messages.filter((m) => typeof m === "string").map((message) => ({ type: "TEXT", message })) };
    }
  }
  if (n.conditionalNode) n.conditionalNode = sequenceV2(n.conditionalNode);
  if (n.unconditionalNode) n.unconditionalNode = sequenceV2(n.unconditionalNode);
  return n;
}

/** Removes empty values (null, "", [], {}) so results cost fewer tokens. */
export function compact(value: unknown, depth = 0): unknown {
  if (depth > 12) return value;
  if (Array.isArray(value)) return value.map((v) => compact(v, depth + 1)).filter((v) => v !== undefined);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const c = compact(v, depth + 1);
      if (c === undefined || c === null || c === "" || (Array.isArray(c) && !c.length) || (typeof c === "object" && c && !Array.isArray(c) && !Object.keys(c).length)) continue;
      out[k] = c;
    }
    return out;
  }
  return value;
}
