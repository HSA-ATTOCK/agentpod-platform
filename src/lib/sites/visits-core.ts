import { createHmac } from "node:crypto";

/**
 * Visitor counts for websites Baba made, without cookies: each published page loads a tiny image from
 * Baba's server (/api/visits/<slug>?p=<page>&r=<where from>). Nothing is stored in the visitor's browser.
 * A visitor is a hash of the day, the site, their internet address and browser name, keyed with a server
 * secret: the same person counts once a day on one site, but can't be followed to another day or site,
 * and the address itself is never saved. No "server-only" import: unit tests use this file directly.
 */

export const VISIT_PATH = "/api/visits/";

/** "/api/forms/<slug>" (or the full address) → "/api/visits/<slug>" on the same address. */
export function visitUrlFor(formEndpoint: string) {
  return formEndpoint.replace(/\/api\/forms\/([a-z0-9]+)$/, "/api/visits/$1");
}

const MARK = "data-baba-visits";

/** The snippet: the page address (without the site's base path) and the other site's name, if any. */
export function visitCounter(endpoint: string, basePath: string) {
  const url = JSON.stringify(endpoint);
  const base = JSON.stringify(basePath.replace(/\/+$/, ""));
  return (
    `<script ${MARK}>(function(){try{var b=${base},p=location.pathname;if(b&&p.indexOf(b)===0)p=p.slice(b.length)||"/";` +
    `var r="";try{r=document.referrer?new URL(document.referrer).hostname:""}catch(e){}` +
    `var i=new Image();i.referrerPolicy="no-referrer";i.src=${url}+"?p="+encodeURIComponent(p)+"&r="+encodeURIComponent(r)}catch(e){}})()</script>` +
    `<noscript><img ${MARK} src="${endpoint.replace(/"/g, "&quot;")}?p=-" alt="" width="1" height="1" style="position:absolute;left:-9999px"></noscript>`
  );
}

/** Adds the counter before the page's last </body> (or at the end), once. */
export function withVisitCounter(html: string, endpoint: string, basePath: string) {
  if (html.includes(MARK)) return html;
  const snippet = visitCounter(endpoint, basePath);
  return /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${snippet}</body>`) : `${html}${snippet}`;
}

/** "/menu/index.html?x=1" → "/menu". Null for anything that isn't a page address. */
export function cleanVisitPath(raw: string): string | null {
  if (!raw || raw[0] !== "/") return null;
  let path = raw.split(/[?#]/)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(path)) return null;
  path = path
    .replace(/\/{2,}/g, "/")
    .replace(/\/index\.html?$/i, "/")
    .replace(/\.html?$/i, "");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return (path || "/").slice(0, 200);
}

/** "https://www.Google.com/search" → "google.com"; "" for the site itself, made-up or local names. */
export function cleanSource(raw: string, ownHost = "") {
  let host = raw.trim().toLowerCase();
  if (!host) return "";
  if (host.includes("/")) {
    try {
      host = new URL(host.includes("://") ? host : `https://${host}`).hostname;
    } catch {
      return "";
    }
  }
  host = host.replace(/^www\./, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || host.length > 120) return "";
  return host === ownHost.toLowerCase().replace(/^www\./, "") ? "" : host;
}

const BOTS = /bot|crawl|spider|slurp|headless|lighthouse|preview|externalhit|curl|wget|python|node-fetch|axios|go-http|java\/|monitor|uptime|scan/i;
export const isBot = (userAgent: string) => !userAgent.trim() || BOTS.test(userAgent);

export function visitorId(secret: string, day: string, siteId: string, ip: string, userAgent: string) {
  return createHmac("sha256", `baba-visits:${secret}`).update(`${day}|${siteId}|${ip}|${userAgent}`).digest("hex").slice(0, 32);
}

export type VisitRow = { day: string; kind: string; key: string; views: number; visitors: number };
export type Count = { key: string; views: number; visitors: number };
export type VisitSummary = {
  visitors: number;
  views: number;
  formMessages: number;
  /** Form messages per 100 visitors (one decimal), null without visitors. */
  conversion: number | null;
  topPages: Count[];
  topSources: Count[];
  daily: { day: string; visitors: number; views: number }[];
};

function top(rows: VisitRow[], kind: string, n: number) {
  const byKey = new Map<string, Count>();
  for (const r of rows.filter((x) => x.kind === kind)) {
    const c = byKey.get(r.key) ?? { key: r.key, views: 0, visitors: 0 };
    c.views += r.views;
    c.visitors += r.visitors;
    byKey.set(r.key, c);
  }
  return [...byKey.values()].sort((a, b) => b.views - a.views || a.key.localeCompare(b.key)).slice(0, n);
}

/** Totals for the days from..to (YYYY-MM-DD, both included). A page's visitors are added up day by day. */
export function summarizeVisits(rows: VisitRow[], formMessages: number, range: { from: string; to: string }): VisitSummary {
  const totals = rows.filter((r) => r.kind === "total");
  const visitors = totals.reduce((s, r) => s + r.visitors, 0);
  const views = totals.reduce((s, r) => s + r.views, 0);
  const daily: VisitSummary["daily"] = [];
  for (let t = Date.parse(`${range.from}T00:00:00Z`); t <= Date.parse(`${range.to}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    const row = totals.filter((r) => r.day === day);
    daily.push({ day, visitors: row.reduce((s, r) => s + r.visitors, 0), views: row.reduce((s, r) => s + r.views, 0) });
  }
  return {
    visitors,
    views,
    formMessages,
    conversion: visitors ? Math.round((formMessages / visitors) * 1000) / 10 : null,
    topPages: top(rows, "page", 5),
    topSources: top(rows, "source", 5),
    daily,
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** One line for the daily briefing, or null when nobody visited. */
export function visitsLine(siteName: string, s: VisitSummary) {
  if (!s.views) return null;
  const parts = [`${siteName}: ${plural(s.visitors, "visitor")}, ${plural(s.views, "page view")}, ${plural(s.formMessages, "form message")}.`];
  if (s.topPages[0]) parts.push(`Busiest page: ${s.topPages[0].key}.`);
  if (s.topSources[0]) parts.push(`Most came from ${s.topSources[0].key}.`);
  return parts.join(" ");
}
