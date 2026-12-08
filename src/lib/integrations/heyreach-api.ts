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
export const NODE_TYPES = ["CONNECTION_REQUEST", "MESSAGE", "INMAIL", "LIKE_POST", "CHECK_IS_CONNECTION", "CHECK_IS_OPEN_PROFILE", "SEND_LEAD_TO_INSTANTLY", "SEND_LEAD_TO_SMARTLEAD", "END"];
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
  return { call, read };
}

const page = (offset?: number, limit?: number, max = 100) => ({ offset: Math.max(0, Math.floor(offset ?? 0)), limit: Math.min(max, Math.max(1, Math.floor(limit ?? Math.min(max, 50)))) });
const seg = (v: string | number) => encodeURIComponent(String(v));
type Counts = { addedLeadsCount?: number; updatedLeadsCount?: number; failedLeadsCount?: number };
type Pair = { linkedInAccountId?: number; lead: LeadIn };

/** True when HeyReach answered "not found" for the endpoint itself (used to fall back to an older version). */
const missing = (error: unknown) => error instanceof HeyReachError && error.status === 404;

export function createHeyReachApi(apiKey: string, options: Options = {}) {
  const { call, read } = caller(apiKey, options);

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
    updateInboxSync: (accountId: number, inboxScrapeMode: string) => call<unknown>("POST", "/li_account/UpdateInboxConfiguration", { body: { accountId, inboxScrapeMode } }),
    removeAccount: (accountId: number, force?: boolean) => call<unknown>("DELETE", `/li_account/RemoveAccount/${seg(accountId)}`, { body: force === undefined ? {} : { force } }),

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
    updateSchedule: (campaignId: number, schedule: unknown) => call<unknown>("POST", "/campaign/UpdateSchedule", { body: { campaignId, schedule } }),
    updateAccounts: (campaignId: number, linkedInAccountIds: number[]) => call<unknown>("POST", "/campaign/UpdateAccounts", { body: { campaignId, linkedInAccountIds } }),
    addCampaignAccounts: (campaignId: number, linkedInAccountIds: number[]) => call<unknown>("POST", "/campaign/AddLinkedInAccountsToCampaign", { body: { campaignId, linkedInAccountIds } }),
    removeCampaignAccounts: (campaignId: number, linkedInAccountIds: number[]) => call<unknown>("POST", "/campaign/RemoveLinkedInAccountsFromCampaign", { body: { campaignId, linkedInAccountIds } }),
    /** A new draft campaign with the sequence and schedule of another one. (HeyReach spells the senders field with three c's.) */
    createFromTemplate: (p: CampaignSettings & { campaignIdForTemplate: number; linkedInAccountIds: number[] }) => {
      const { linkedInAccountIds, ...rest } = p;
      return call<{ campaignId?: number }>("POST", "/campaign/CreateCampaignFromTemplate", { body: { ...rest, linkedInAcccountIdsForCampaign: linkedInAccountIds } });
    },
    /** Uses AddLeadsToCampaignV2; if this HeyReach doesn't have it, the older AddLeadsToCampaign. */
    addLeadsToCampaign: async (p: { campaignId: number; accountLeadPairs: Pair[]; resumeFinishedCampaign?: boolean; resumePausedCampaign?: boolean }) => {
      try {
        return await call<Counts>("POST", "/campaign/AddLeadsToCampaignV2", { body: p });
      } catch (error) {
        if (!missing(error)) throw error;
        return call<Counts>("POST", "/campaign/AddLeadsToCampaign", { body: p });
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
        return call<Counts>("POST", "/list/AddLeadsToList", { body: { listId, leads } });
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
    network: (p: { senderId: number; pageNumber?: number; pageSize?: number }) =>
      read<Record<string, unknown>>("POST", "/MyNetwork/GetMyNetworkForSender", { body: { senderId: p.senderId, pageNumber: Math.max(1, Math.floor(p.pageNumber ?? 1)), pageSize: Math.min(100, Math.max(1, Math.floor(p.pageSize ?? 50))) } }),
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
    /** 1–100 people, each with at least one of profileUrl, email, linkedinId, fullName. */
    blacklistLeads: (leads: BlockedLead[]) => call<unknown>("POST", "/blacklist/AddLeads", { body: { leads } }),
    /** 1–100 companies, each with url (its LinkedIn page), name, or both. */
    blacklistCompanies: (companies: { url?: string; name?: string }[]) => call<unknown>("POST", "/blacklist/AddCompanies", { body: { companies } }),
    unblacklistLeads: (ids: number[]) => call<unknown>("POST", "/blacklist/RemoveLeads", { body: { ids } }),
    unblacklistCompanies: (ids: number[]) => call<unknown>("POST", "/blacklist/RemoveCompanies", { body: { ids } }),

    // ---- Email lookup (HeyReach looks for a lead's email; may use HeyReach credits) ----
    enrichEmail: (p: { profileUrl?: string; leadMemberId?: string }) => call<Record<string, unknown>>("POST", "/enrichment/enrich-email", { body: clean(p) }),
    enrichEmailJob: (jobId: number) => read<Record<string, unknown>>("GET", `/enrichment/enrich-email/check-job/${seg(jobId)}`),

    // ---- Voice (read only: voice messages, cloned voices, ElevenLabs) ----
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
    /** seatsLimit: a number sets the cap, null removes it, undefined leaves it. */
    updateWorkspace: (workspaceId: number, p: { workspaceName?: string; seatsLimit?: number | null }) =>
      call<unknown>("PATCH", `/management/organizations/workspaces/${seg(workspaceId)}`, {
        body: { ...clean({ workspaceName: p.workspaceName }), ...(p.seatsLimit === undefined ? {} : { seatsLimit: p.seatsLimit === null ? null : { value: p.seatsLimit } }) },
      }),
    apiKeys: (workspaceId: number) => read<unknown>("GET", `/management/organizations/api-keys/workspaces/${seg(workspaceId)}`),
    /** Types: PUBLIC, N8N, MAKE, ZAPIER, MCP. The answer holds the new key: never pass it to the AI. */
    createApiKey: (workspaceId: number, apiKeyType: string) => call<unknown>("POST", `/management/organizations/api-keys/workspaces/${seg(workspaceId)}`, { body: { apiKeyType } }),
    users: (p: { offset?: number; limit?: number; role?: string; invitationStatus?: string[] } = {}) => read<Page>("POST", "/management/organizations/users", { body: users(p) }),
    user: (userId: number) => read<Record<string, unknown>>("GET", `/management/organizations/users/${seg(userId)}`),
    workspaceUsers: (workspaceId: number, p: { offset?: number; limit?: number; role?: string; invitationStatus?: string[] } = {}) =>
      read<Page>("POST", `/management/organizations/users/workspaces/${seg(workspaceId)}`, { body: users(p) }),
    /** Invitations come back as links (HeyReach sends no email). */
    inviteAdmins: (inviterEmail: string, emails: string[]) => call<unknown>("POST", "/management/organizations/users/invite/admins", { body: { inviterEmail, emails } }),
    inviteManagers: (inviterEmail: string, emails: string[], workspaceIds: number[]) =>
      call<unknown>("POST", "/management/organizations/users/invite/managers", { body: { inviterEmail, emails, workspaceIds } }),
    inviteMembers: (inviterEmail: string, emails: string[], workspaceIds: number[], permissions: Record<string, boolean>) =>
      call<unknown>("POST", "/management/organizations/users/invite/members", { body: { inviterEmail, emails, workspaceIds, permissions } }),
    linkedInAccounts: (p: { offset?: number; limit?: number; keyword?: string; workspaceIds?: number[] } = {}) =>
      read<Page>("POST", "/management/organizations/linkedin-accounts", { body: { ...page(p.offset, p.limit), ...clean({ keyword: p.keyword, workspaceIds: p.workspaceIds }) } }),
    deleteLinkedInAccount: (linkedInAccountId: number, forceDelete?: boolean) =>
      call<unknown>("DELETE", `/management/organizations/linkedin-accounts/${seg(linkedInAccountId)}`, { body: forceDelete === undefined ? {} : { forceDelete } }),
    moveLinkedInAccount: (linkedInAccountId: number, workspaceId: number) =>
      call<unknown>("POST", "/management/organizations/linkedin-accounts/MoveToWorkspace", { body: { linkedInAccountId, workspaceId } }),
  };
}

export type HeyReachOrgApi = ReturnType<typeof createHeyReachOrgApi>;

export type Header = { name: string; value: string };
export type BlockedLead = { profileUrl?: string; email?: string; linkedinId?: string; fullName?: string };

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
  excludeListId?: number;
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
 * in plain words for the approval card. Rules from HeyReach: every path ends in END; steps that branch
 * (connection request, message, the two checks) need both a "yes" (conditionalNode) and a "no"
 * (unconditionalNode) path; each node has actionDelay + actionDelayUnit HOUR or DAY. HeyReach checks
 * the rest itself (e.g. at least 3 hours before a connection request's next step).
 */
export function describeSequence(seq: unknown): { lines: string[]; problems: string[] } {
  const lines: string[] = [];
  const problems: string[] = [];
  const BRANCHING = new Set(["CONNECTION_REQUEST", "MESSAGE", "CHECK_IS_CONNECTION", "CHECK_IS_OPEN_PROFILE"]);
  const YES: Record<string, string> = { CONNECTION_REQUEST: "if accepted", MESSAGE: "if they reply", CHECK_IS_CONNECTION: "if connected", CHECK_IS_OPEN_PROFILE: "if open profile" };
  const NO: Record<string, string> = { CONNECTION_REQUEST: "if not accepted", MESSAGE: "if no reply", CHECK_IS_CONNECTION: "if not connected", CHECK_IS_OPEN_PROFILE: "if not open profile" };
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
    const unit = typeof n.actionDelayUnit === "string" ? n.actionDelayUnit.toUpperCase() : "";
    if (!DELAY_UNITS.has(unit)) problems.push(`${where} (${type}): actionDelayUnit must be HOUR or DAY.`);
    if (!Number.isFinite(delay) || delay < 0) problems.push(`${where} (${type}): actionDelay must be 0 or more.`);
    const wait = delay > 0 ? `after ${delay} ${unit === "DAY" ? "day" : "hour"}${delay === 1 ? "" : "s"}: ` : "";
    const payload = (n.payload && typeof n.payload === "object" ? n.payload : {}) as Record<string, unknown>;
    const messages = Array.isArray(payload.messages) ? payload.messages.filter((m) => typeof m === "string") : [];
    const quote = messages.length ? ` "${(messages[0] as string).slice(0, 160)}${(messages[0] as string).length > 160 ? "…" : ""}"${messages.length > 1 ? ` (+${messages.length - 1} variation${messages.length > 2 ? "s" : ""})` : ""}` : "";
    const pad = "  ".repeat(depth);
    const words: Record<string, string> = {
      CONNECTION_REQUEST: `Connection request${messages.length && messages.some((m) => (m as string).trim()) ? ` with note${quote}` : " (no note)"}`,
      MESSAGE: `Message${quote}`,
      INMAIL: `InMail${typeof payload.subject === "string" ? ` "${payload.subject.slice(0, 80)}"` : ""}${quote}`,
      LIKE_POST: "Like their latest post",
      VIEW_PROFILE: "View their profile",
      FOLLOW: "Follow them",
      CHECK_IS_CONNECTION: "Check: already connected?",
      CHECK_IS_OPEN_PROFILE: "Check: open profile?",
      SEND_LEAD_TO_INSTANTLY: "Send the lead to Instantly",
      SEND_LEAD_TO_SMARTLEAD: "Send the lead to Smartlead",
      END: "End",
    };
    lines.push(`${pad}${prefix}${wait}${words[type] ?? `${type} (a step type Baba doesn't know; HeyReach checks it)`}`);
    if ((type === "MESSAGE" || type === "INMAIL") && !messages.some((m) => (m as string).trim())) problems.push(`${where} (${type}): payload.messages needs the message text.`);
    if ((type === "MESSAGE" || type === "INMAIL" || type === "CONNECTION_REQUEST") && messages.some((m) => /\{[A-Za-z_]+\}|\{\{/.test(m as string)) && typeof payload.fallbackMessage !== "string") {
      problems.push(`${where} (${type}): uses personal fields like {FIRST_NAME}, so add payload.fallbackMessage (used when a field is empty).`);
    }
    if (type === "END") return;
    if (BRANCHING.has(type)) {
      walk(n.conditionalNode, depth + 1, `${YES[type]} → `, `${where} → ${YES[type]}`);
      walk(n.unconditionalNode, depth + 1, `${NO[type]} → `, `${where} → ${NO[type]}`);
    } else {
      walk(n.unconditionalNode ?? n.conditionalNode, depth, "then ", `${where} → next`);
    }
  };
  walk(seq, 0, "", "Step 1");
  return { lines, problems };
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
