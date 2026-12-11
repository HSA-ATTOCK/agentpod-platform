/**
 * Search Console and Google Analytics 4, read-only, for Baba's SEO work with real numbers.
 * Each call uses a connected Google account's token (it never reaches Claude) and returns plain
 * text for Claude to read. No database or server code here, so it can be tested against a
 * fake Google.
 *
 * Google APIs used (each must be switched on in the workspace's Google Cloud project):
 *   Search Console API      GET  www.googleapis.com/webmasters/v3/sites
 *                           POST www.googleapis.com/webmasters/v3/sites/{site}/searchAnalytics/query
 *                           GET  www.googleapis.com/webmasters/v3/sites/{site}/sitemaps
 *                           POST searchconsole.googleapis.com/v1/urlInspection/index:inspect
 *   Analytics Admin API     GET  analyticsadmin.googleapis.com/v1beta/accountSummaries
 *   Analytics Data API      POST analyticsdata.googleapis.com/v1beta/properties/{id}:runReport
 */

export const SEO_TOOL_NAMES = new Set([
  "search_console_sites",
  "search_console_performance",
  "search_console_inspect_url",
  "search_console_sitemaps",
  "analytics_properties",
  "analytics_report",
]);

export const SEO_TOOL_LABELS: Record<string, string> = {
  search_console_sites: "Listing your Search Console sites",
  search_console_performance: "Reading Google search results data",
  search_console_inspect_url: "Checking if Google has indexed a page",
  search_console_sitemaps: "Checking your sitemaps in Search Console",
  analytics_properties: "Listing your Google Analytics properties",
  analytics_report: "Reading Google Analytics",
};

/** A problem Claude can act on (shown as the tool's answer). */
export class SeoError extends Error {}

type Input = Record<string, unknown>;
type Options = { fetch?: typeof fetch; now?: () => Date };

const SC_DIMENSIONS = ["query", "page", "country", "device", "date", "searchAppearance"];
const SC_TYPES = ["web", "image", "video", "news", "discover", "googleNews"];
const DEVICES = ["DESKTOP", "MOBILE", "TABLET"];
const MAX_ROWS = 500;
const MAX_TEXT = 40_000;
/** Search Console's numbers settle about three days after the day they're for. */
const SC_DELAY_DAYS = 3;

const count = (n: number) => Math.round(n).toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cell = (value: string) => value.replace(/[|\r\n]+/g, " ").trim();
const cut = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n…[cut off: ask for fewer rows]` : text);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function str(input: Input, key: string) {
  const value = input[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function list(input: Input, key: string) {
  const value = input[key];
  if (value === undefined || value === null || value === "") return undefined;
  const items = Array.isArray(value) ? value : String(value).split(",");
  return items.map((v) => String(v).trim()).filter(Boolean);
}

function limit(input: Input, key: string, fallback: number) {
  const value = Number(input[key]);
  return Number.isFinite(value) && value >= 1 ? Math.min(Math.floor(value), MAX_ROWS) : fallback;
}

// ---- Search Console ----

/** A Search Console property as Google names it: https://www.example.com/ or sc-domain:example.com. */
function siteOf(input: Input) {
  const raw = str(input, "site");
  if (!raw) throw new SeoError("Which site? Give `site` as Search Console shows it (list them with search_console_sites).");
  if (/^sc-domain:[a-z0-9.-]+\.[a-z]{2,}$/i.test(raw)) return raw.toLowerCase();
  try {
    const url = new URL(raw);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.search && !url.hash) {
      return url.pathname.endsWith("/") ? url.toString() : `${url.toString()}/`;
    }
  } catch {
    // falls through
  }
  throw new SeoError(`"${raw}" isn't a Search Console site. Give it exactly as Search Console shows it: https://www.example.com/ or sc-domain:example.com (list them with search_console_sites).`);
}

function day(input: Input, key: string) {
  const value = str(input, key);
  if (value === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw new SeoError(`${key} must be a date as YYYY-MM-DD.`);
  return value;
}

function scRange(input: Input, now: Date) {
  const end = day(input, "end_date") ?? isoDay(now.getTime() - SC_DELAY_DAYS * 86_400_000);
  const start = day(input, "start_date") ?? isoDay(Date.parse(`${end}T00:00:00Z`) - 27 * 86_400_000);
  if (start > end) throw new SeoError("start_date is after end_date.");
  return { start, end };
}

function scFilters(input: Input) {
  const filters: { dimension: string; operator: string; expression: string }[] = [];
  const pageContains = str(input, "page_contains");
  const queryContains = str(input, "query_contains");
  const country = str(input, "country");
  const device = str(input, "device");
  if (pageContains) filters.push({ dimension: "page", operator: "contains", expression: pageContains });
  if (queryContains) filters.push({ dimension: "query", operator: "contains", expression: queryContains });
  if (country) {
    if (!/^[a-z]{3}$/i.test(country)) throw new SeoError("country is a three-letter code, e.g. gbr, usa or pak.");
    filters.push({ dimension: "country", operator: "equals", expression: country.toLowerCase() });
  }
  if (device) {
    if (!DEVICES.includes(device.toUpperCase())) throw new SeoError("device is DESKTOP, MOBILE or TABLET.");
    filters.push({ dimension: "device", operator: "equals", expression: device.toUpperCase() });
  }
  return filters.length ? [{ groupType: "and", filters }] : undefined;
}

type ScRow = { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number };

function permissionName(level: string) {
  return (
    { siteOwner: "owner", siteFullUser: "full user", siteRestrictedUser: "restricted user", siteUnverifiedUser: "not verified" } as Record<string, string>
  )[level] ?? level;
}

/** Is a page part of a Search Console property? */
function inProperty(site: string, page: string) {
  let url: URL;
  try {
    url = new URL(page);
  } catch {
    return false;
  }
  if (site.startsWith("sc-domain:")) {
    const domain = site.slice("sc-domain:".length);
    const host = url.hostname.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  }
  return url.toString().startsWith(site);
}

// ---- Google Analytics ----

/** A GA4 property id: "123456789" or "properties/123456789". */
function propertyOf(input: Input) {
  const raw = str(input, "property");
  if (!raw) throw new SeoError("Which property? Give `property` as its number (list them with analytics_properties).");
  if (/^UA-/i.test(raw)) {
    throw new SeoError("Universal Analytics (UA-…) properties stopped collecting data in 2023 and can't be read any more. Use the Google Analytics 4 property (a number; list them with analytics_properties).");
  }
  const match = raw.match(/^(?:properties\/)?(\d{1,20})$/);
  if (!match) throw new SeoError(`"${raw}" isn't a Google Analytics property. It's a number like 123456789 (list them with analytics_properties).`);
  return match[1];
}

function gaDay(input: Input, key: string, fallback: string) {
  const value = str(input, key) ?? fallback;
  const ok = /^(today|yesterday|\d{1,4}daysAgo)$/.test(value) || (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)));
  if (!ok) throw new SeoError(`${key} must be YYYY-MM-DD, today, yesterday or NdaysAgo (e.g. 28daysAgo).`);
  return value;
}

function gaNames(input: Input, key: string, fallback: string[], max: number, what: string) {
  const names = list(input, key) ?? fallback;
  if (names.length > max) throw new SeoError(`Google Analytics takes at most ${max} ${what}s in one report.`);
  for (const name of names) {
    if (!/^[A-Za-z][A-Za-z0-9_]*(:[A-Za-z0-9_.-]+)?$/.test(name)) throw new SeoError(`"${name}" isn't a Google Analytics ${what} name (e.g. sessions, totalUsers, date, pagePath).`);
  }
  return names;
}

function gaValue(value: string, type: string | undefined) {
  const n = Number(value);
  if (!Number.isFinite(n)) return cell(value);
  if (type === "TYPE_INTEGER" || Number.isInteger(n)) return count(n);
  return n.toFixed(2);
}

// ---- The client ----

export function createGoogleSeoApi(token: string, options: Options = {}) {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());

  /** One call to Google, with Google's errors turned into next steps. `about` names what was asked for. */
  async function google<T>(url: string, init: { method?: string; body?: unknown } = {}, about?: { site?: string; property?: string }): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(url, {
        method: init.method ?? "GET",
        headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
        body: init.body ? JSON.stringify(init.body) : undefined,
      });
    } catch {
      throw new SeoError("Couldn't reach Google. Try again in a moment.");
    }
    if (response.ok) return (await response.json()) as T;

    const data = (await response.json().catch(() => null)) as {
      error?: { message?: string; details?: { reason?: string; metadata?: { activationUrl?: string; serviceTitle?: string } }[] };
    } | null;
    const message = data?.error?.message ?? "";
    const disabled = data?.error?.details?.find((d) => d.reason === "SERVICE_DISABLED");
    if (disabled) {
      const service = disabled.metadata?.serviceTitle ?? "A Google API Baba needs";
      const link = disabled.metadata?.activationUrl ?? "";
      const safe = /^https:\/\/console\.(developers|cloud)\.google\.com\//.test(link);
      throw new SeoError(
        `${service} is switched off in this workspace's Google Cloud project. ${safe ? `Turn it on here: ${link}` : "Turn it on in Google Cloud Console → APIs & Services → Library."} Then wait a minute and try again.`,
      );
    }
    if (response.status === 403 && /insufficient.*scope/i.test(message)) {
      throw new SeoError(
        'This Google account hasn\'t given Baba Search Console and Analytics access yet. Call request_connection with service "google" and access ["seo"] so the user gets a button to allow it (read-only).',
      );
    }
    if (about?.site && (response.status === 403 || response.status === 404) && /permission|not.*found/i.test(message)) {
      throw new SeoError(
        `This Google account can't see ${about.site} in Search Console. Check the address with search_console_sites (a domain property looks like sc-domain:example.com), or add this account as a user of the property in Search Console.`,
      );
    }
    if (about?.property && (response.status === 403 || response.status === 404)) {
      throw new SeoError(`This Google account can't see Google Analytics property ${about.property}. List the ones it can see with analytics_properties.`);
    }
    if (response.status === 429) throw new SeoError("Google's limit for this was reached. Wait a minute and try again, or ask for less.");
    if (response.status === 401) throw new SeoError("Google didn't accept the sign-in. Reconnect Google in Integrations.");
    throw new SeoError(`Google returned ${response.status}${message ? `: ${message.slice(0, 300)}` : ""}`);
  }

  const scUrl = (site: string, path: string) => `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}${path}`;

  return {
    async sites() {
      const data = await google<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>("https://www.googleapis.com/webmasters/v3/sites");
      const sites = data.siteEntry ?? [];
      if (!sites.length) return "This Google account has no sites in Search Console. Add and verify the site at search.google.com/search-console, or connect the Google account that has it.";
      return `Search Console sites this account can see:\n${sites.map((s) => `- ${s.siteUrl} (${permissionName(s.permissionLevel)})`).join("\n")}`;
    },

    async performance(input: Input) {
      const site = siteOf(input);
      const { start, end } = scRange(input, now());
      const dimensions = list(input, "dimensions") ?? ["query"];
      const bad = dimensions.filter((d) => !SC_DIMENSIONS.includes(d));
      if (bad.length) throw new SeoError(`Unknown dimension ${bad.join(", ")}. Use any of: ${SC_DIMENSIONS.join(", ")}.`);
      const type = str(input, "search_type") ?? "web";
      if (!SC_TYPES.includes(type)) throw new SeoError(`search_type is one of: ${SC_TYPES.join(", ")}.`);
      const filterGroups = scFilters(input);
      const rowLimit = limit(input, "row_limit", 25);
      const base = { startDate: start, endDate: end, type, ...(filterGroups ? { dimensionFilterGroups: filterGroups } : {}), dataState: "final" };
      const url = scUrl(site, "/searchAnalytics/query");
      const totals = await google<{ rows?: ScRow[] }>(url, { method: "POST", body: { ...base, dimensions: [] } }, { site });
      const data = await google<{ rows?: ScRow[] }>(url, { method: "POST", body: { ...base, dimensions, rowLimit } }, { site });
      const total = totals.rows?.[0];
      const lines = [`Search Console: ${site}, ${start} to ${end} (${type} search).`];
      lines.push(
        total
          ? `Total: ${count(total.clicks)} clicks, ${count(total.impressions)} impressions, CTR ${(total.ctr * 100).toFixed(1)}%, average position ${total.position.toFixed(1)}.`
          : "Total: no clicks or impressions for these dates and filters.",
      );
      const rows = data.rows ?? [];
      if (rows.length) {
        lines.push(`Top ${plural(rows.length, "row")}:`, `${dimensions.join(" | ")} | clicks | impressions | CTR | position`);
        for (const r of rows) {
          lines.push(`${(r.keys ?? []).map(cell).join(" | ")} | ${count(r.clicks)} | ${count(r.impressions)} | ${(r.ctr * 100).toFixed(1)}% | ${r.position.toFixed(1)}`);
        }
        if (rows.length === rowLimit) lines.push(`(Only the top ${rowLimit}. Ask with a higher row_limit, up to ${MAX_ROWS}, or a filter, to see more.)`);
      }
      return cut(lines.join("\n"));
    },

    async inspect(input: Input) {
      const site = siteOf(input);
      const page = str(input, "url");
      if (!page) throw new SeoError("Which page? Give `url`, the full address of the page.");
      if (!inProperty(site, page)) throw new SeoError(`${page} isn't part of ${site}. Inspect it with the Search Console site it belongs to.`);
      const data = await google<{
        inspectionResult?: {
          inspectionResultLink?: string;
          indexStatusResult?: Record<string, unknown> & { sitemap?: string[]; referringUrls?: string[] };
        };
      }>("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", { method: "POST", body: { inspectionUrl: page, siteUrl: site, languageCode: "en-GB" } }, { site });
      const r = data.inspectionResult?.indexStatusResult ?? {};
      const field = (label: string, key: string) => (typeof r[key] === "string" && r[key] ? [`${label}: ${r[key] as string}`] : []);
      return [
        `Google's index status for ${page}:`,
        ...field("Verdict", "verdict"),
        ...field("Coverage", "coverageState"),
        ...field("Indexing allowed", "indexingState"),
        ...field("robots.txt", "robotsTxtState"),
        ...field("Last fetch", "pageFetchState"),
        ...field("Last crawled", "lastCrawlTime"),
        ...field("Crawled as", "crawledAs"),
        ...field("Google's chosen canonical", "googleCanonical"),
        ...field("Page's own canonical", "userCanonical"),
        ...(r.sitemap?.length ? [`In sitemaps: ${r.sitemap.join(", ")}`] : []),
        ...(r.referringUrls?.length ? [`Linked from: ${r.referringUrls.slice(0, 5).join(", ")}`] : []),
        ...(data.inspectionResult?.inspectionResultLink ? [`Full report: ${data.inspectionResult.inspectionResultLink}`] : []),
      ].join("\n");
    },

    async sitemaps(input: Input) {
      const site = siteOf(input);
      const data = await google<{
        sitemap?: { path: string; lastDownloaded?: string; isPending?: boolean; warnings?: string; errors?: string; contents?: { submitted?: string; indexed?: string }[] }[];
      }>(scUrl(site, "/sitemaps"), {}, { site });
      const maps = data.sitemap ?? [];
      if (!maps.length) return `No sitemaps submitted for ${site}. Submit one in Search Console → Sitemaps (usually ${site.startsWith("sc-domain:") ? "https://<the site>/sitemap.xml" : `${site}sitemap.xml`}).`;
      return `Sitemaps for ${site}:\n${maps
        .map((m) => {
          const submitted = (m.contents ?? []).reduce((sum, c) => sum + Number(c.submitted ?? 0), 0);
          const indexed = (m.contents ?? []).reduce((sum, c) => sum + Number(c.indexed ?? 0), 0);
          const read = m.lastDownloaded ? `read by Google ${m.lastDownloaded}` : "not read by Google yet";
          return `- ${m.path}: ${read}${m.isPending ? " (waiting to be read again)" : ""}; ${submitted} pages submitted, ${indexed} indexed; ${plural(Number(m.warnings ?? 0), "warning")}, ${plural(Number(m.errors ?? 0), "error")}`;
        })
        .join("\n")}`;
    },

    async properties() {
      type Summary = { account: string; displayName: string; propertySummaries?: { property: string; displayName: string }[] };
      const accounts: Summary[] = [];
      let page = "";
      for (let i = 0; i < 5; i++) {
        const data = await google<{ accountSummaries?: Summary[]; nextPageToken?: string }>(
          `https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`,
        );
        accounts.push(...(data.accountSummaries ?? []));
        if (!data.nextPageToken) break;
        page = data.nextPageToken;
      }
      if (!accounts.length) return "This Google account has no Google Analytics accounts. Connect the Google account that has the site's Analytics, or add this one as a user in Analytics → Admin → Property access management.";
      return `Google Analytics properties this account can see:\n\n${accounts
        .map((a) => `${a.displayName}\n${(a.propertySummaries ?? []).map((p) => `- ${p.displayName} (property ${p.property.replace("properties/", "")})`).join("\n") || "- (no properties)"}`)
        .join("\n\n")}`;
    },

    async report(input: Input) {
      const property = propertyOf(input);
      const metrics = gaNames(input, "metrics", ["sessions", "totalUsers", "screenPageViews"], 10, "metric");
      const dimensions = gaNames(input, "dimensions", [], 9, "dimension");
      const startDate = gaDay(input, "start_date", "28daysAgo");
      const endDate = gaDay(input, "end_date", "yesterday");
      const rowLimit = limit(input, "limit", 25);
      const orderBy = str(input, "order_by") ?? metrics[0];
      const orderBys = dimensions.includes(orderBy) ? [{ dimension: { dimensionName: orderBy } }] : [{ metric: { metricName: metrics.includes(orderBy) ? orderBy : metrics[0] }, desc: true }];
      type Row = { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] };
      const data = await google<{
        metricHeaders?: { name: string; type?: string }[];
        rows?: Row[];
        totals?: Row[];
        rowCount?: number;
        metadata?: { timeZone?: string };
      }>(
        `https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`,
        {
          method: "POST",
          body: {
            dateRanges: [{ startDate, endDate }],
            dimensions: dimensions.map((name) => ({ name })),
            metrics: metrics.map((name) => ({ name })),
            limit: rowLimit,
            orderBys,
            metricAggregations: ["TOTAL"],
          },
        },
        { property },
      );
      const types = (data.metricHeaders ?? []).map((h) => h.type);
      const values = (r: Row) => (r.metricValues ?? []).map((v, i) => gaValue(v.value, types[i]));
      const rows = data.rows ?? [];
      const lines = [`Google Analytics: property ${property}, ${startDate} to ${endDate}${data.metadata?.timeZone ? ` (${data.metadata.timeZone})` : ""}.`];
      if (!rows.length) {
        lines.push("No data for these dates.");
        return lines.join("\n");
      }
      lines.push([...dimensions, ...metrics].join(" | "));
      for (const r of rows) lines.push([...(r.dimensionValues ?? []).map((v) => cell(v.value)), ...values(r)].join(" | "));
      const total = data.totals?.[0];
      if (total && dimensions.length) lines.push(["Total", ...dimensions.slice(1).map(() => ""), ...values(total)].join(" | "));
      if (data.rowCount && data.rowCount > rows.length) lines.push(`(Showing ${rows.length} of ${count(data.rowCount)} rows. Ask with a higher limit, up to ${MAX_ROWS}, to see more.)`);
      return cut(lines.join("\n"));
    },
  };
}

export type GoogleSeoApi = ReturnType<typeof createGoogleSeoApi>;

/** Runs one SEO tool. Throws SeoError with a message for Claude when something is wrong. */
export async function runSeoTool(name: string, input: Input, api: GoogleSeoApi): Promise<string> {
  switch (name) {
    case "search_console_sites":
      return api.sites();
    case "search_console_performance":
      return api.performance(input);
    case "search_console_inspect_url":
      return api.inspect(input);
    case "search_console_sitemaps":
      return api.sitemaps(input);
    case "analytics_properties":
      return api.properties();
    case "analytics_report":
      return api.report(input);
    default:
      throw new SeoError(`Unknown tool "${name}".`);
  }
}
