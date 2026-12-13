/**
 * The daily check of every website's links: which addresses to open, which are due, and when to tell
 * the owners. Pure (no database or browser), so it's unit-tested; link-watch.ts runs it.
 */

export type WatchedSite = {
  id: string;
  name: string;
  status: string;
  current_version: number | null;
  expires_at: string;
  production_url: string | null;
  production_version: number | null;
  custom_domain: string | null;
  domain_status: string | null;
};

export type LinkKind = "preview" | "live" | "domain" | "vercel" | "cloudflare";
/** An address of the site and the version of it that's there (to know its pages). */
export type WatchedLink = { kind: LinkKind; url: string; version: number | null };
export type LastCheck = { checked_at: string | null; claimed_at: string | null };
export type CheckResult = { ok: boolean; broken: boolean; text: string };

const DAY = 24 * 3_600_000;
/** An hourly timer: "a day" is anything from 23 hours, so the time of day doesn't creep later */
const DUE_AFTER = DAY - 3_600_000;
/** A check takes under 2 minutes; a claim older than this was abandoned (a restart) */
const CLAIM_MS = 15 * 60_000;

const clean = (url: string) => url.replace(/\/+$/, "");

/** The addresses visitors can open now. hosted: the site's deployments on Vercel or Cloudflare. */
export function linksToWatch(site: WatchedSite, previewUrl: string, hosted: { kind: "vercel" | "cloudflare"; url: string }[], now = Date.now()): WatchedLink[] {
  if (site.status === "disabled") return [];
  const links: WatchedLink[] = [];
  if (site.current_version && Date.parse(site.expires_at) > now) links.push({ kind: "preview", url: clean(previewUrl), version: site.current_version });
  if (site.production_url && site.production_version) links.push({ kind: "live", url: clean(site.production_url), version: site.production_version });
  if (site.custom_domain && site.domain_status === "live" && site.production_version) {
    links.push({ kind: "domain", url: `https://${site.custom_domain}`, version: site.production_version });
  }
  for (const h of hosted) {
    if (/^https:\/\/[^\s/]+/.test(h.url)) links.push({ kind: h.kind, url: clean(h.url), version: site.current_version });
  }
  const seen = new Set<string>();
  return links.filter((l) => !seen.has(l.url) && seen.add(l.url));
}

/** The links to check in this run: not checked for a day (never-checked first, then the oldest), at most `max`. */
export function dueLinks<S extends WatchedSite>(sites: { site: S; links: WatchedLink[] }[], last: Map<string, LastCheck>, now: number, max: number) {
  const due: { site: S; link: WatchedLink; since: number }[] = [];
  for (const { site, links } of sites) {
    for (const link of links) {
      const row = last.get(link.url);
      if (row?.claimed_at && now - Date.parse(row.claimed_at) < CLAIM_MS) continue;
      const since = row?.checked_at ? Date.parse(row.checked_at) : 0;
      if (now - since >= DUE_AFTER) due.push({ site, link, since });
    }
  }
  return due.sort((a, b) => a.since - b.since).slice(0, max);
}

const KIND_LABEL: Record<LinkKind, string> = {
  preview: "preview link",
  live: "live address",
  domain: "own domain",
  vercel: "Vercel address",
  cloudflare: "Cloudflare address",
};

/** The note for the workspace's owners and admins: when a link breaks, and when it works again. Nothing otherwise. */
export function linkNotice(site: { name: string }, link: WatchedLink, before: { ok: boolean | null; broken: boolean | null } | null, result: CheckResult) {
  const where = `${KIND_LABEL[link.kind]} ${link.url}`;
  if (result.broken && !before?.broken) {
    const problems = result.text
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .slice(0, 4)
      .join("\n");
    return {
      kind: "broken" as const,
      title: `${site.name}: the website isn't working for visitors`,
      body: `Baba's daily check opened the ${where} like a visitor and found:\n${problems}\nAsk Baba: "The daily check says ${site.name} isn't working. Please fix it and publish it again."`,
    };
  }
  if (!result.broken && before?.broken) {
    return { kind: "fixed" as const, title: `${site.name} works again`, body: `Baba's daily check opened the ${where} and it works for visitors again.` };
  }
  return null;
}
