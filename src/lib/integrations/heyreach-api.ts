/**
 * HeyReach public API client used by Baba's HeyReach connection (an API key made in
 * HeyReach → Settings → Integrations → Public API).
 *
 * Base URL https://api.heyreach.io/api/public, key in the X-API-KEY header, 300 requests a minute.
 * Endpoints, methods and fields follow HeyReach's own n8n node and the heyreach-cli package
 * (both read, not run). Lists are paged with offset/limit (max 100, lead lists 1000) and come back
 * as { totalCount, items }; MyNetwork pages with pageNumber/pageSize.
 *
 * The API can't delete a campaign or a list, edit a lead's details, or connect a LinkedIn account
 * (that needs the person's LinkedIn login in HeyReach itself).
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

export function createHeyReachApi(apiKey: string, options: Options = {}) {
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
  const page = (offset?: number, limit?: number, max = 100) => ({ offset: Math.max(0, Math.floor(offset ?? 0)), limit: Math.min(max, Math.max(1, Math.floor(limit ?? Math.min(max, 50)))) });

  return {
    // ---- Account ----
    checkKey: () => read<unknown>("GET", "/auth/CheckApiKey"),
    accounts: (p: { offset?: number; limit?: number; keyword?: string } = {}) => read<Page>("POST", "/li_account/GetAll", { body: { ...page(p.offset, p.limit), ...(p.keyword ? { keyword: p.keyword } : {}) } }),
    account: (accountId: number) => read<Record<string, unknown>>("GET", "/li_account/GetById", { query: { accountId } }),

    // ---- Campaigns ----
    campaigns: (p: { offset?: number; limit?: number; keyword?: string; statuses?: string[]; accountIds?: number[] } = {}) =>
      read<Page>("POST", "/campaign/GetAll", {
        body: { ...page(p.offset, p.limit), ...(p.keyword ? { keyword: p.keyword } : {}), ...(p.statuses?.length ? { statuses: p.statuses } : {}), ...(p.accountIds?.length ? { accountIds: p.accountIds } : {}) },
      }),
    campaign: (campaignId: number) => read<Record<string, unknown>>("GET", "/campaign/GetById", { query: { campaignId } }),
    campaignSequence: (campaignId: number) => read<Record<string, unknown>>("GET", "/campaign/GetCampaignSequence", { query: { campaignId } }),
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
    addLeadsToCampaign: (p: { campaignId: number; accountLeadPairs: { linkedInAccountId?: number; lead: LeadIn }[]; resumeFinishedCampaign?: boolean; resumePausedCampaign?: boolean }) =>
      call<{ addedLeadsCount?: number; updatedLeadsCount?: number; failedLeadsCount?: number }>("POST", "/campaign/AddLeadsToCampaignV2", { body: p }),
    stopLeadInCampaign: (p: { campaignId: number; leadMemberId?: string; leadUrl?: string }) => call<unknown>("POST", "/campaign/StopLeadInCampaign", { body: p }),

    // ---- Inbox ----
    conversations: (p: { offset?: number; limit?: number; filters?: Body } = {}) => read<Page>("POST", "/inbox/GetConversationsV2", { body: { ...page(p.offset, p.limit), filters: p.filters ?? {} } }),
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
    addLeadsToList: (listId: number, leads: LeadIn[]) => call<{ addedLeadsCount?: number; updatedLeadsCount?: number; failedLeadsCount?: number }>("POST", "/list/AddLeadsToListV2", { body: { listId, leads } }),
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
    network: (p: { senderId: number; pageNumber?: number; pageSize?: number }) =>
      read<Record<string, unknown>>("POST", "/MyNetwork/GetMyNetworkForSender", { body: { senderId: p.senderId, pageNumber: Math.max(1, Math.floor(p.pageNumber ?? 1)), pageSize: Math.min(100, Math.max(1, Math.floor(p.pageSize ?? 50))) } }),
    isConnection: (p: { senderAccountId: number; leadProfileUrl?: string; leadLinkedInId?: string }) => read<unknown>("POST", "/MyNetwork/IsConnection", { body: clean(p) }),

    // ---- Webhooks ----
    webhooks: (p: { offset?: number; limit?: number } = {}) => read<Page>("POST", "/webhooks/GetAllWebhooks", { body: page(p.offset, p.limit) }),
    webhook: (webhookId: number) => read<Record<string, unknown>>("GET", "/webhooks/GetWebhookById", { query: { webhookId } }),
    createWebhook: (p: { webhookName: string; webhookUrl: string; eventType: string; campaignIds?: number[] }) => call<unknown>("POST", "/webhooks/CreateWebhook", { body: clean(p) }),
    updateWebhook: (webhookId: number, p: { webhookName?: string; webhookUrl?: string; eventType?: string; campaignIds?: number[]; isActive?: boolean }) =>
      call<unknown>("PATCH", "/webhooks/UpdateWebhook", { query: { webhookId }, body: clean(p) }),
    deleteWebhook: (webhookId: number) => call<unknown>("DELETE", "/webhooks/DeleteWebhook", { query: { webhookId } }),
  };
}

export type HeyReachApi = ReturnType<typeof createHeyReachApi>;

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
