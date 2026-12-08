/**
 * Websites in one place: how Baba's previewed websites (the sites table) and the projects Baba put
 * on the workspace's Vercel account (vercel_deploys, and the connection's older recent-deploys list)
 * become one list, one page per website, and what "Redeploy" deploys.
 * No "server-only" import: the unit tests use this file directly.
 */

export type DeployRow = {
  project: string;
  deploymentId: string;
  url: string;
  production: boolean;
  status: "building" | "ready" | "failed" | "canceled" | "timeout";
  source: "site" | "zip" | "rebuild" | "rollback";
  siteId: string | null;
  siteVersion: number | null;
  zipName: string | null;
  conversationId: string | null;
  createdBy: string | null;
  createdAt: string;
  error: string | null;
};

/** The connection's recent-deploys list, from before the deploy history existed. */
export type LegacyDeploy = { project: string; url: string; at: string; siteId?: string; production: boolean; deploymentId?: string };

/** A project's history, plus what only the connection's older list remembers (as site deploys when it names a website). */
export function withLegacyDeploys(rows: DeployRow[], legacy: LegacyDeploy[], project: string): DeployRow[] {
  const known = new Set(rows.map((r) => r.deploymentId || r.url));
  const extra = legacy
    .filter((l) => l.project === project && !known.has(l.deploymentId ?? "") && !known.has(l.url))
    .map(
      (l): DeployRow => ({
        project,
        deploymentId: l.deploymentId ?? "",
        url: l.url,
        production: l.production,
        status: "ready",
        source: l.siteId ? "site" : "rebuild",
        siteId: l.siteId ?? null,
        siteVersion: null,
        zipName: null,
        conversationId: null,
        createdBy: null,
        createdAt: l.at,
        error: null,
      }),
    );
  return [...rows, ...extra].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export type SiteBrief = {
  id: string;
  name: string;
  previewUrl: string;
  status: string;
  expired: boolean;
  currentVersion: number | null;
  productionUrl: string | null;
  customDomain: string | null;
  domainStatus: string | null;
  conversationId: string | null;
  updatedAt: string;
};

/** A Baba website on the workspace's own Cloudflare account. `urls`: own domains first, then workers.dev. */
/**
 * One deploy Baba made to Cloudflare (newest first, 20 per site). `how`: from a chat, the website page's
 * Redeploy, or making an earlier version live again. `by`: the person's user id.
 */
export type CloudflareDeployEntry = {
  at: string;
  by: string | null;
  siteVersion: number | null;
  conversationId: string | null;
  status: "ready" | "failed";
  how: "chat" | "redeploy" | "rollback";
  error?: string;
  files?: number;
  uploaded?: number;
};

/**
 * A Baba website on the workspace's own Cloudflare account. `urls`: own domains first, then workers.dev.
 * `version`: the website version that's live there. `history`: its deploys, newest first.
 */
/** `paths`: addresses under another domain that show the site (https://6wix.com/bb/), also in `urls`. */
export type CloudflareHosting = { siteId: string; worker: string; urls: string[]; paths?: string[]; at: string; version: number | null; history: CloudflareDeployEntry[] };

/** What Redeploy on a website's page would put on Cloudflare. */
export type CloudflareRedeployPlan = { kind: "newest" | "again" | "none"; version: number | null; label: string; detail: string };

export function cloudflareRedeployPlan(currentVersion: number | null, liveVersion: number | null): CloudflareRedeployPlan {
  if (currentVersion === null) return { kind: "none", version: null, label: "nothing to deploy", detail: "This website has no published version. Publish its preview first." };
  if (liveVersion === currentVersion) {
    return {
      kind: "again",
      version: currentVersion,
      label: `version ${currentVersion} again`,
      detail: "The live site already has the newest version. Redeploying uploads it again (useful if it was changed on Cloudflare by hand).",
    };
  }
  return {
    kind: "newest",
    version: currentVersion,
    label: `version ${currentVersion} (the newest)`,
    detail: liveVersion === null ? `Redeploy puts version ${currentVersion} live.` : `The live site is version ${liveVersion}. Redeploy puts version ${currentVersion} live.`,
  };
}

/**
 * The deploy history as the website's page shows it: which entry is live now, and which can be made
 * live again (a working deploy of another version that's still saved; one button per version).
 */
export function cloudflareHistoryView(history: CloudflareDeployEntry[], liveVersion: number | null, savedVersions: number[]) {
  const liveIndex = history.findIndex((h) => h.status === "ready");
  const offered = new Set<number>();
  return history.map((entry, index) => {
    const v = entry.siteVersion;
    const canMakeLive = entry.status === "ready" && v !== null && v !== liveVersion && savedVersions.includes(v) && !offered.has(v);
    if (canMakeLive) offered.add(v);
    return { ...entry, liveNow: index === liveIndex, canMakeLive, older: v !== null && liveVersion !== null && v < liveVersion };
  });
}

export type WebsiteListItem = {
  /** "site" pages are /sites/<id>; "app" pages (Vercel only) are /sites/vercel/<project>. */
  kind: "site" | "app";
  id: string;
  name: string;
  href: string;
  previewUrl: string | null;
  previewState: "live" | "expired" | "off" | null;
  /** Addresses that serve the live website, own domains first. */
  liveUrls: string[];
  vercelProjects: string[];
  /** Hosted by Baba (sites.production_url) rather than Vercel. */
  babaLiveUrl: string | null;
  lastDeploy: { at: string; status: DeployRow["status"] | "unknown"; project: string } | null;
  /** Where it lives on Cloudflare, if Baba put it there (added after merging). */
  cloudflare?: CloudflareHosting | null;
  conversationIds: string[];
  updatedAt: string;
};

/** Adds where each Baba website lives on Cloudflare (the newest Cloudflare site, if it's there twice). */
export function withCloudflare(items: WebsiteListItem[], hosting: CloudflareHosting[]): WebsiteListItem[] {
  return items.map((item) => {
    if (item.kind !== "site") return item;
    const mine = hosting.filter((h) => h.siteId === item.id).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return { ...item, cloudflare: mine[0] ?? null };
  });
}

export const websiteHref = (kind: "site" | "app", id: string) => (kind === "site" ? `/sites/${id}` : `/sites/vercel/${encodeURIComponent(id)}`);

/** A project's production addresses as links: its own domains first, then .vercel.app ones. */
export function liveUrlsFor(domains: string[]) {
  const unique = [...new Set(domains.map((d) => d.toLowerCase()))];
  return [...unique.filter((d) => !d.endsWith(".vercel.app")), ...unique.filter((d) => d.endsWith(".vercel.app"))].map((d) => `https://${d}`);
}

/** "wmet-site" → "Wmet site" (for projects that have no Baba website name). */
export function projectTitle(project: string) {
  const words = project.replace(/[-_.]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : project;
}

/**
 * One list of websites: each Baba website (with the Vercel projects it was deployed to), then each
 * Vercel project Baba deployed that isn't a Baba website (an app from a source zip). Newest first.
 * `projectDomains`: each Vercel project's production domains, when Vercel could be asked.
 */
export function mergeWebsites(input: {
  sites: SiteBrief[];
  deploys: DeployRow[];
  legacy: LegacyDeploy[];
  projectDomains?: Map<string, string[]> | null;
}): WebsiteListItem[] {
  const siteIds = new Set(input.sites.map((s) => s.id));
  // Every deploy Baba knows about, newest first (the history, plus older ones only the connection remembers)
  const known = new Set(input.deploys.map((d) => `${d.project}|${d.url}`));
  const all: DeployRow[] = [
    ...input.deploys,
    ...input.legacy
      .filter((l) => !known.has(`${l.project}|${l.url}`))
      .map(
        (l): DeployRow => ({
          project: l.project,
          deploymentId: "",
          url: l.url,
          production: l.production,
          status: "ready",
          source: l.siteId ? "site" : "zip",
          siteId: l.siteId ?? null,
          siteVersion: null,
          zipName: null,
          conversationId: null,
          createdBy: null,
          createdAt: l.at,
          error: null,
        }),
      ),
  ].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const byProject = new Map<string, DeployRow[]>();
  for (const d of all) byProject.set(d.project, [...(byProject.get(d.project) ?? []), d]);
  // A project belongs to the Baba website it was last deployed from
  const projectSite = new Map<string, string>();
  for (const [project, rows] of byProject) {
    const fromSite = rows.find((r) => r.siteId && siteIds.has(r.siteId));
    if (fromSite?.siteId) projectSite.set(project, fromSite.siteId);
  }
  const domainsOf = (project: string) => input.projectDomains?.get(project) ?? [];
  const last = (rows: DeployRow[]) => (rows[0] ? { at: rows[0].createdAt, status: rows[0].status, project: rows[0].project } : null);
  const conversationsOf = (rows: DeployRow[], extra: (string | null)[] = []) =>
    [...new Set([...extra, ...rows.map((r) => r.conversationId)].filter((c): c is string => Boolean(c)))];

  const items: WebsiteListItem[] = input.sites.map((site) => {
    const projects = [...projectSite].filter(([, id]) => id === site.id).map(([p]) => p);
    const rows = projects.flatMap((p) => byProject.get(p) ?? []).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const lastRow = last(rows);
    return {
      kind: "site",
      id: site.id,
      name: site.name,
      href: websiteHref("site", site.id),
      previewUrl: site.previewUrl,
      previewState: site.status === "disabled" ? "off" : site.expired ? "expired" : "live",
      liveUrls: liveUrlsFor(projects.flatMap(domainsOf)),
      vercelProjects: projects,
      babaLiveUrl: site.productionUrl,
      lastDeploy: lastRow,
      conversationIds: conversationsOf(rows, [site.conversationId]),
      updatedAt: [site.updatedAt, lastRow?.at].filter((v): v is string => Boolean(v)).sort().pop() ?? site.updatedAt,
    };
  });

  for (const [project, rows] of byProject) {
    if (projectSite.has(project)) continue;
    const production = rows.filter((r) => r.production);
    const lastRow = last(rows);
    items.push({
      kind: "app",
      id: project,
      name: projectTitle(project),
      href: websiteHref("app", project),
      previewUrl: rows.find((r) => !r.production && r.status === "ready")?.url ?? null,
      previewState: null,
      // Before Vercel answers: the newest live deployment's own address
      liveUrls: domainsOf(project).length ? liveUrlsFor(domainsOf(project)) : production.find((r) => r.status === "ready")?.url ? [production.find((r) => r.status === "ready")!.url] : [],
      vercelProjects: [project],
      babaLiveUrl: null,
      lastDeploy: lastRow,
      conversationIds: conversationsOf(rows),
      updatedAt: lastRow?.at ?? new Date(0).toISOString(),
    });
  }
  return items.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export type RedeployPlan =
  | { kind: "site"; siteId: string; label: string; detail: string }
  | { kind: "zip"; zipName: string; conversationId: string; label: string; detail: string }
  | { kind: "rebuild"; deploymentId: string; label: string; detail: string }
  | { kind: "none"; label: string; detail: string };

/**
 * What "Redeploy" puts live: the newest version of whatever the last deploy from Baba came from
 * (a Baba website's current version, or the newest zip with the same name in that chat). Without
 * one, Vercel builds what's live again.
 */
export function redeployPlan(input: {
  rows: DeployRow[];
  /** The deployment serving production now (Vercel's answer). */
  currentId: string | null;
  site?: { id: string; name: string; currentVersion: number | null } | null;
}): RedeployPlan {
  const source = input.rows.find((r) => r.production && (r.source === "site" || r.source === "zip"));
  if (source?.source === "site" && input.site && source.siteId === input.site.id && input.site.currentVersion !== null) {
    const was = source.siteVersion;
    return {
      kind: "site",
      siteId: input.site.id,
      label: `Version ${input.site.currentVersion} of "${input.site.name}"`,
      detail:
        was !== null && was !== input.site.currentVersion
          ? `The live site is version ${was}. Redeploy puts version ${input.site.currentVersion} live.`
          : `Puts the website's current version (${input.site.currentVersion}) live again, with its forms still sending messages to Baba.`,
    };
  }
  if (source?.source === "zip" && source.zipName && source.conversationId) {
    return {
      kind: "zip",
      zipName: source.zipName,
      conversationId: source.conversationId,
      label: `The newest ${source.zipName}`,
      detail: `Deploys the newest ${source.zipName} from the chat it came from (Vercel installs and builds it again).`,
    };
  }
  if (input.currentId) {
    return { kind: "rebuild", deploymentId: input.currentId, label: "What's live now", detail: "Vercel builds what's live now again, with the project's current settings (for example after changing a setting)." };
  }
  return { kind: "none", label: "Nothing to redeploy", detail: "This project has nothing live on Vercel yet. Ask Baba to deploy it." };
}

/** A domain's state in plain words. */
export function domainState(domain: { verified: boolean; misconfigured: boolean | null; redirect: string | null }): { tone: "ok" | "waiting" | "unknown"; text: string } {
  if (!domain.verified) return { tone: "waiting", text: "Waiting for the record that proves the domain is yours" };
  if (domain.misconfigured === null) return { tone: "unknown", text: "Couldn't check its DNS just now" };
  if (domain.misconfigured) return { tone: "waiting", text: "Waiting for its DNS records" };
  return { tone: "ok", text: domain.redirect ? `Working (sends visitors on to ${domain.redirect})` : "Working" };
}
