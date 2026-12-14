import { parse } from "node-html-parser";
import { routes } from "@/config/routes";
import { languagesIn } from "@/lib/sites/translate-core";

/**
 * The weekly SEO watch, the part that doesn't need the database (so unit tests use it directly):
 * checks of a website's pages that need no Google account, the week's Google Search Console numbers
 * against the week before, and the plain-words summary for the bell notice and the email.
 */

export type PageIssue = { key: string; page: string; message: string; severity: "fix" | "improve" };

const TITLE_MAX = 60;
const DESCRIPTION_MAX = 160;

/** Problems on a website's pages (translated copies in language folders are left out). */
export function auditSite(pages: { path: string; html: string }[], paths: string[], robotsTxt: string | null): PageIssue[] {
  const languages = languagesIn(paths);
  const issues: PageIssue[] = [];
  const add = (kind: string, page: string, message: string, severity: PageIssue["severity"] = "improve") => issues.push({ key: `${kind}:${page}`, page, message, severity });
  const titles = new Map<string, string>();
  for (const { path, html } of pages) {
    if (languages.some((l) => path.startsWith(`${l}/`))) continue;
    const root = parse(html, { blockTextElements: { script: true, style: true, noscript: true, pre: true } });
    const title = root.querySelector("title")?.text.trim() ?? "";
    if (!title) add("title", path, "No page title (the blue link people click in Google)", "fix");
    else if (title.length > TITLE_MAX) add("long-title", path, `Title is ${title.length} characters; Google shows about ${TITLE_MAX}, so the end is cut off`);
    if (title) {
      const same = titles.get(title.toLowerCase());
      if (same) add("duplicate-title", path, `Has the same title as ${same}; give each page its own`);
      else titles.set(title.toLowerCase(), path);
    }
    const description = root.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() ?? "";
    if (!description) add("description", path, "No search description (the grey text under the link in Google)");
    else if (description.length > DESCRIPTION_MAX) add("description", path, `Search description is ${description.length} characters; Google shows about ${DESCRIPTION_MAX}`);
    const headings = root.querySelectorAll("h1").length;
    if (!headings) add("h1", path, "No main heading (h1)");
    else if (headings > 1) add("many-h1", path, `${headings} main headings (h1); one is clearer for Google`);
    const noAlt = root.querySelectorAll("img").filter((img) => !img.hasAttribute("alt")).length;
    if (noAlt) add("alt", path, `${noAlt} picture${noAlt === 1 ? " has" : "s have"} no description (alt text) for Google and screen readers`);
    const robots = root.querySelector('meta[name="robots"]')?.getAttribute("content") ?? "";
    if (/noindex/i.test(robots)) add("noindex", path, "Hidden from Google (noindex): it won't show up in search", "fix");
    if (!root.querySelector("html")?.getAttribute("lang")) add("lang", path, "The page doesn't say which language it's in");
    if (!root.querySelector('meta[name="viewport"]')) add("viewport", path, "Not set up for phones (no viewport tag), which Google ranks lower", "fix");
  }
  if (!paths.some((p) => p.toLowerCase() === "sitemap.xml")) add("no-sitemap", "site", "No sitemap.xml, which helps Google find every page");
  if (robotsTxt && /user-agent:\s*\*/i.test(robotsTxt) && /^\s*disallow:\s*\/\s*$/im.test(robotsTxt)) add("robots-blocks", "site", "robots.txt tells Google not to look at the website at all", "fix");
  return issues.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "fix" ? -1 : 1) || a.page.localeCompare(b.page));
}

/** What's new since last week's keys (nothing is new the first time) and how many went away. */
export function compareIssues(previous: string[] | null, current: PageIssue[]) {
  if (!previous) return { added: [] as PageIssue[], fixed: 0 };
  const before = new Set(previous);
  const now = new Set(current.map((i) => i.key));
  return { added: current.filter((i) => !before.has(i.key)), fixed: [...before].filter((k) => !now.has(k)).length };
}

// ---------------------------------------------------------------------------
// Google Search Console
// ---------------------------------------------------------------------------

export type SearchTotals = { clicks: number; impressions: number; ctr: number; position: number };
export type QueryMove = { query: string; clicks: number; change: number };
export type SearchWeek = { site: string; range: string; current: SearchTotals; previous: SearchTotals; up: QueryMove[]; down: QueryMove[] };

const DAY = 86_400_000;
/** Search Console's numbers settle a few days late, so the week ends 4 days ago. */
const DELAY_DAYS = 4;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMonth = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

function rangeLabel(start: string, end: string) {
  return start.slice(5, 7) === end.slice(5, 7) ? `${Number(start.slice(8, 10))}–${dayMonth(end)}` : `${dayMonth(start)} – ${dayMonth(end)}`;
}

async function google<T>(token: string, url: string, fetcher: typeof fetch, body?: unknown): Promise<T> {
  const response = await fetcher(url, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(`Google returned ${response.status}${data?.error?.message ? `: ${data.error.message.slice(0, 200)}` : ""}`);
  }
  return (await response.json()) as T;
}

/** The Search Console sites this Google account can really see. */
export async function listSearchSites(token: string, fetcher: typeof fetch = fetch) {
  const data = await google<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>(token, "https://www.googleapis.com/webmasters/v3/sites", fetcher);
  return (data.siteEntry ?? []).filter((s) => s.permissionLevel !== "siteUnverifiedUser").map((s) => s.siteUrl);
}

type Row = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };

/** Last full week of Google search numbers against the week before, and the searches that moved most. */
export async function searchWeek(token: string, site: string, now: Date, fetcher: typeof fetch = fetch): Promise<SearchWeek> {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const end = today - DELAY_DAYS * DAY;
  const weeks = [
    { start: iso(end - 6 * DAY), end: iso(end) },
    { start: iso(end - 13 * DAY), end: iso(end - 7 * DAY) },
  ];
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`;
  const ask = (w: { start: string; end: string }, dimensions: string[]) =>
    google<{ rows?: Row[] }>(token, url, fetcher, { startDate: w.start, endDate: w.end, dimensions, type: "web", dataState: "all", ...(dimensions.length ? { rowLimit: 250 } : {}) }).then((d) => d.rows ?? []);
  const [nowTotals, beforeTotals, nowQueries, beforeQueries] = await Promise.all([ask(weeks[0], []), ask(weeks[1], []), ask(weeks[0], ["query"]), ask(weeks[1], ["query"])]);
  const totals = (rows: Row[]): SearchTotals => ({ clicks: rows[0]?.clicks ?? 0, impressions: rows[0]?.impressions ?? 0, ctr: rows[0]?.ctr ?? 0, position: rows[0]?.position ?? 0 });
  const before = new Map(beforeQueries.map((r) => [r.keys?.[0] ?? "", r.clicks ?? 0]));
  const after = new Map(nowQueries.map((r) => [r.keys?.[0] ?? "", r.clicks ?? 0]));
  const moves = [...new Set([...before.keys(), ...after.keys()])]
    .filter(Boolean)
    .map((query) => ({ query, clicks: after.get(query) ?? 0, change: (after.get(query) ?? 0) - (before.get(query) ?? 0) }));
  return {
    site,
    range: rangeLabel(weeks[0].start, weeks[0].end),
    current: totals(nowTotals),
    previous: totals(beforeTotals),
    up: moves.filter((m) => m.change > 0).sort((a, b) => b.change - a.change).slice(0, 5),
    down: moves.filter((m) => m.change < 0).sort((a, b) => a.change - b.change).slice(0, 5),
  };
}

// ---------------------------------------------------------------------------
// The summary
// ---------------------------------------------------------------------------

export type SiteReport = { id: string; name: string; pages: number; issues: PageIssue[]; added: PageIssue[]; fixed: number };
export type Section = { title: string; lines: string[]; link: { label: string; url: string } };

const count = (n: number) => Math.round(n).toLocaleString("en-GB");
function percent(now: number, before: number) {
  if (!before) return now ? "new" : "no change";
  const p = Math.round(((now - before) / before) * 100);
  return p === 0 ? "no change" : `${p > 0 ? "+" : "−"}${Math.abs(p)}%`;
}
function position(now: number, before: number) {
  if (!now) return "";
  const diff = Math.round((before - now) * 10) / 10;
  const change = !before || diff === 0 ? "" : diff > 0 ? ` (better by ${diff.toFixed(1)})` : ` (worse by ${Math.abs(diff).toFixed(1)})`;
  return `, average position ${now.toFixed(1)}${change}`;
}
const quoted = (q: string) => `“${q.slice(0, 80)}”`;

export function seoWatchSummary(input: { workspaceName: string; weekOf: string; origin: string; sites: SiteReport[]; search: SearchWeek[]; searchNote: string | null }) {
  const sections: Section[] = [];
  for (const s of input.search) {
    const lines = [
      `${s.range}: ${count(s.current.clicks)} clicks (${percent(s.current.clicks, s.previous.clicks)}), ${count(s.current.impressions)} impressions (${percent(s.current.impressions, s.previous.impressions)})${position(s.current.position, s.previous.position)}`,
      ...s.up.slice(0, 3).map((q) => `Up: ${quoted(q.query)} ${count(q.clicks)} clicks (+${q.change})`),
      ...s.down.slice(0, 3).map((q) => `Down: ${quoted(q.query)} ${count(q.clicks)} clicks (${q.change})`),
    ];
    sections.push({ title: `Google search: ${s.site.replace(/^sc-domain:/, "")}`, lines, link: { label: "Ask Baba what to do about it", url: `${input.origin}${routes.ask}` } });
  }
  if (input.searchNote) sections.push({ title: "Google search", lines: [input.searchNote], link: { label: "Open Integrations", url: `${input.origin}${routes.integrations}` } });
  for (const site of input.sites) {
    const lines: string[] = [];
    if (!site.issues.length) lines.push(`No problems found on ${site.pages} page${site.pages === 1 ? "" : "s"}.`);
    for (const issue of site.added.slice(0, 5)) lines.push(`New: ${issue.page === "site" ? "" : `${issue.page}: `}${issue.message}`);
    if (site.fixed) lines.push(`${site.fixed} fixed since last week.`);
    const older = site.issues.filter((i) => !site.added.some((a) => a.key === i.key));
    if (older.length) {
      const urgent = older.filter((i) => i.severity === "fix").length;
      lines.push(`Still to do: ${older.length}${urgent ? ` (${urgent} to fix first)` : ""}`);
      for (const issue of older.slice(0, 3)) lines.push(`${issue.page === "site" ? "" : `${issue.page}: `}${issue.message}`);
    }
    sections.push({ title: site.name, lines, link: { label: "Open the website", url: `${input.origin}${routes.sites}/${site.id}` } });
  }
  const added = input.sites.reduce((n, s) => n + s.added.length, 0);
  const parts = [
    input.sites.length ? (added ? `${added} new problem${added === 1 ? "" : "s"} on your websites` : "No new problems on your websites") : "No websites to check yet",
    ...input.search.slice(0, 1).map((s) => `Google clicks ${percent(s.current.clicks, s.previous.clicks)}`),
  ];
  return { heading: `SEO this week: ${input.workspaceName} (week of ${dayMonth(input.weekOf)})`, summary: `${parts.join(". ")}.`, sections };
}
