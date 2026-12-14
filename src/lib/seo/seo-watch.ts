import "server-only";
import { routes } from "@/config/routes";
import { approvedTimeZones } from "@/lib/briefing/briefing";
import { digestDueWeek, localNow, safeTimeZone } from "@/lib/briefing/time";
import { canManage, type AppContext } from "@/lib/data/context";
import { allRows } from "@/lib/data/all-rows";
import { sendEmail } from "@/lib/email/mailer";
import { seoWatchEmail } from "@/lib/email/templates";
import { hasAccess } from "@/lib/integrations/google/access";
import { serverOrigin } from "@/lib/origin";
import { audit, notifyInApp } from "@/lib/platform/account";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { maintenanceOn } from "@/lib/platform/maintenance";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { auditSite, compareIssues, listSearchSites, searchWeek, seoWatchSummary, type PageIssue, type SearchWeek, type SiteReport } from "./seo-watch-core";

/**
 * The weekly SEO watch: every Monday from 08:00 (the time zone of the workspace's first owner), the
 * owners and admins of each workspace with a website get a bell notice and an email: problems on
 * the websites (new, fixed, still to do) and, with Google Search Console connected, last week's
 * clicks and searches against the week before. No AI involved, so it costs nothing to run.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SITES = 10;
const MAX_PAGES = 60;
const MAX_SEARCH_SITES = 3;
const MIGRATION = "20270122090000_seo_watch.sql";

export class SeoWatchError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Google for the watch: a token with its access, or null when no Google account is connected. Tests pass a stand-in. */
export type GoogleForWatch = { token: (workspaceId: string) => Promise<{ token: string; scopes: readonly string[] | null } | null>; fetcher?: typeof fetch };

const realGoogle: GoogleForWatch = {
  token: async (workspaceId) => {
    const { googleAccessToken } = await import("@/lib/integrations/google/oauth");
    return googleAccessToken(workspaceId);
  },
};

type Site = { id: string; name: string; current_version: number };

const isPage = (path: string) => /\.html?$/i.test(path);

/** Problems on one website's current version (its pages and robots.txt; pictures aren't downloaded). */
export async function checkSite(site: Site) {
  const db = getSupabaseAdmin();
  const { data } = await db.from("site_versions").select("files").eq("site_id", site.id).eq("version", site.current_version).maybeSingle();
  const paths = ((data?.files as string[] | null) ?? []).filter((p) => typeof p === "string");
  const download = async (path: string) => {
    const { data: file } = await db.storage.from("sites").download(`${site.id}/v${site.current_version}/${path}`);
    return file ? file.text() : null;
  };
  const pagePaths = paths.filter(isPage).slice(0, MAX_PAGES);
  const pages = (await Promise.all(pagePaths.map(async (path) => ({ path, html: await download(path) })))).filter((p): p is { path: string; html: string } => p.html !== null);
  const robots = paths.includes("robots.txt") ? await download("robots.txt") : null;
  return { pages: pages.length, issues: auditSite(pages, paths, robots) };
}

async function workspaceSites(workspaceId: string): Promise<Site[]> {
  const { data } = await getSupabaseAdmin()
    .from("sites")
    .select("id, name, current_version, status, workspace_id")
    .eq("workspace_id", workspaceId)
    .neq("status", "disabled")
    .not("current_version", "is", null)
    .order("updated_at", { ascending: false })
    .limit(MAX_SITES);
  // The workspace is checked here too, not only in the query
  return (data ?? []).filter((s) => s.workspace_id === workspaceId && s.status !== "disabled" && s.current_version).map((s) => ({ id: s.id, name: s.name, current_version: s.current_version! }));
}

/** Last week's Google search numbers, or a note saying why there are none. */
async function searchNumbers(workspaceId: string, now: Date, google: GoogleForWatch): Promise<{ search: SearchWeek[]; note: string | null }> {
  let access: Awaited<ReturnType<GoogleForWatch["token"]>>;
  try {
    access = await google.token(workspaceId);
  } catch (error) {
    return { search: [], note: error instanceof Error ? error.message.slice(0, 200) : "Google couldn't be reached." };
  }
  if (!access) return { search: [], note: "Connect Google with Search Console access in Integrations to see your clicks and searches here." };
  if (!hasAccess(access.scopes, "seo")) return { search: [], note: "Give Baba Search Console access in Integrations → Google to see your clicks and searches here." };
  try {
    const sites = (await listSearchSites(access.token, google.fetcher)).slice(0, MAX_SEARCH_SITES);
    if (!sites.length) return { search: [], note: "Your Google account has no Search Console properties yet. Add your website at search.google.com/search-console." };
    const search = await Promise.all(sites.map((site) => searchWeek(access.token, site, now, google.fetcher)));
    return { search, note: null };
  } catch (error) {
    console.error("[seo watch] Search Console failed:", error instanceof Error ? error.message : error);
    return { search: [], note: "Google Search Console didn't answer this time; the numbers will be back next week." };
  }
}

/** Builds the week's report for a workspace. `previous` is last time's problem keys per website. */
export async function buildSeoWatch(workspaceId: string, weekOf: string, previous: Record<string, string[]> | null, now = new Date(), google: GoogleForWatch = realGoogle) {
  const db = getSupabaseAdmin();
  const [{ data: workspace }, sites] = await Promise.all([db.from("workspaces").select("name").eq("id", workspaceId).maybeSingle(), workspaceSites(workspaceId)]);
  const reports: SiteReport[] = [];
  const keys: Record<string, string[]> = {};
  for (const site of sites) {
    const { pages, issues } = await checkSite(site);
    const { added, fixed } = compareIssues(previous?.[site.id] ?? null, issues);
    reports.push({ id: site.id, name: site.name, pages, issues, added, fixed });
    keys[site.id] = issues.map((i) => i.key);
  }
  const { search, note } = await searchNumbers(workspaceId, now, google);
  const report = seoWatchSummary({ workspaceName: workspace?.name ?? "your workspace", weekOf, origin: serverOrigin(), sites: reports, search, searchNote: note });
  return { report, keys, sites: reports.length };
}

async function settingRow(workspaceId: string) {
  return getSupabaseAdmin().from("seo_watch").select("workspace_id, enabled, last_sent_on, last_issues").eq("workspace_id", workspaceId).maybeSingle();
}

/** Builds the report and sends it to the workspace's owners and admins (bell notice and email). */
export async function sendSeoWatch(workspaceId: string, options: { weekOf?: string; now?: Date; google?: GoogleForWatch } = {}) {
  const db = getSupabaseAdmin();
  const now = options.now ?? new Date();
  const { data: managers } = await db.from("workspace_members").select("user_id, role, workspace_id").eq("workspace_id", workspaceId).in("role", ["owner", "admin"]);
  const ids = (managers ?? []).filter((m) => m.workspace_id === workspaceId && canManage(m.role)).map((m) => m.user_id);
  const zones = await approvedTimeZones(db, ids);
  const people = ids.filter((id) => zones.has(id));
  if (!people.length) return { notified: 0, emailed: 0, sites: 0 };
  const { data: row, error } = await settingRow(workspaceId);
  if (error && !isMissingTable(error)) throw new Error(error.message);
  const weekOf = options.weekOf ?? localNow(zones.get(people[0])!, now).date;
  const { report, keys, sites } = await buildSeoWatch(workspaceId, weekOf, (row?.last_issues as Record<string, string[]> | null) ?? null, now, options.google);
  await notifyInApp(people.map((userId) => ({ userId, workspaceId, kind: "info", title: report.heading, body: report.summary, link: routes.sites })));
  const { data: profiles } = await db.from("profiles").select("id, email").in("id", people);
  let emailed = 0;
  for (const p of profiles ?? []) {
    if (!p.email) continue;
    const ok = await sendEmail(seoWatchEmail({ to: p.email, heading: report.heading, preheader: report.summary, sections: report.sections, url: `${serverOrigin()}${routes.sites}` }));
    if (ok) emailed++;
  }
  if (!error) {
    await db.from("seo_watch").upsert({ workspace_id: workspaceId, last_issues: keys, updated_at: new Date().toISOString() }, { onConflict: "workspace_id" });
  }
  return { notified: people.length, emailed, sites };
}

/** The setting for the website page → SEO check. */
export async function seoWatchSetting(ctx: AppContext) {
  const { data, error } = await settingRow(ctx.workspace.id);
  if (error) {
    if (isMissingTable(error)) return { enabled: true, lastSentOn: null, ready: false, canManage: canManage(ctx.workspace.role) };
    throw new Error(error.message);
  }
  return { enabled: data?.enabled ?? true, lastSentOn: data?.last_sent_on ?? null, ready: true, canManage: canManage(ctx.workspace.role) };
}

export async function setSeoWatch(ctx: AppContext, enabled: unknown) {
  if (!canManage(ctx.workspace.role)) throw new SeoWatchError("Only owners and admins can change this.", 403);
  if (typeof enabled !== "boolean") throw new SeoWatchError("Say whether it's on or off.");
  const { error } = await getSupabaseAdmin().from("seo_watch").upsert({ workspace_id: ctx.workspace.id, enabled, updated_at: new Date().toISOString() }, { onConflict: "workspace_id" });
  if (error) {
    if (isMissingTable(error)) throw new SeoWatchError(`Run the database update ${MIGRATION} first (Admin → System health lists it).`, 409);
    throw new Error(error.message);
  }
  await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, action: enabled ? "seo_watch.enabled" : "seo_watch.disabled", targetType: "workspace", targetId: ctx.workspace.id });
  return seoWatchSetting(ctx);
}

/** "Send it now": this week's report straight away (owners and admins). */
export async function sendSeoWatchNow(ctx: AppContext, google?: GoogleForWatch) {
  if (!canManage(ctx.workspace.role)) throw new SeoWatchError("Only owners and admins can send it.", 403);
  return sendSeoWatch(ctx.workspace.id, { google });
}

/** The website page → SEO check: the problems on this website now. */
export async function siteSeoCheck(ctx: AppContext, siteId: string): Promise<{ pages: number; issues: PageIssue[] }> {
  if (!UUID.test(siteId)) throw new SeoWatchError("Website not found.", 404);
  const { data: site } = await getSupabaseAdmin().from("sites").select("id, name, current_version, workspace_id").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!site || site.workspace_id !== ctx.workspace.id) throw new SeoWatchError("Website not found.", 404);
  if (!site.current_version) throw new SeoWatchError("This website has no saved version yet.");
  return checkSite({ id: site.id, name: site.name, current_version: site.current_version });
}

/**
 * Sends the reports that are due: Monday from 08:00 in the time zone of each workspace's first
 * owner, once a week, for workspaces with a website. Each is claimed first, so it goes out once
 * even with several servers.
 */
export async function runDueSeoWatch(now = new Date(), google: GoogleForWatch = realGoogle) {
  if (!isAdminConfigured() || (await maintenanceOn())) return { sent: 0 };
  const db = getSupabaseAdmin();
  const sites = await allRows((a, b) => db.from("sites").select("workspace_id").not("current_version", "is", null).neq("status", "disabled").order("id").range(a, b));
  const workspaceIds = [...new Set(sites.map((s) => s.workspace_id))];
  if (!workspaceIds.length) return { sent: 0 };
  const settings = new Map<string, { enabled: boolean; last_sent_on: string | null }>();
  for (let i = 0; i < workspaceIds.length; i += 200) {
    const { data, error } = await db.from("seo_watch").select("workspace_id, enabled, last_sent_on").in("workspace_id", workspaceIds.slice(i, i + 200));
    if (error) {
      if (!isMissingTable(error)) throw new Error(error.message);
      warnMissingUpdateOnce("Weekly SEO watch emails", "seo_watch");
      return { sent: 0 };
    }
    for (const s of data ?? []) settings.set(s.workspace_id, s);
  }
  const owners = await allRows((a, b) => db.from("workspace_members").select("workspace_id, user_id, created_at").eq("role", "owner").in("workspace_id", workspaceIds).order("created_at").range(a, b));
  const zones = await approvedTimeZones(db, owners.map((o) => o.user_id));
  const zoneOf = new Map<string, string>();
  for (const o of owners) if (!zoneOf.has(o.workspace_id) && zones.has(o.user_id)) zoneOf.set(o.workspace_id, zones.get(o.user_id)!);
  let sent = 0;
  for (const id of workspaceIds) {
    const row = settings.get(id);
    const zone = zoneOf.get(id);
    if (!zone || row?.enabled === false) continue;
    const week = digestDueWeek(safeTimeZone(zone), row?.last_sent_on ?? null, now);
    if (!week) continue;
    // Make sure there's a row to claim, then claim this week (only one server wins)
    if (!row) await db.from("seo_watch").upsert({ workspace_id: id }, { onConflict: "workspace_id", ignoreDuplicates: true });
    const { data: claimed } = await db
      .from("seo_watch")
      .update({ last_sent_on: week, updated_at: new Date().toISOString() })
      .eq("workspace_id", id)
      .eq("enabled", true)
      .or(`last_sent_on.is.null,last_sent_on.neq.${week}`)
      .select("workspace_id, last_sent_on");
    if (!claimed?.some((c) => c.workspace_id === id && c.last_sent_on === week)) continue;
    try {
      if ((await sendSeoWatch(id, { weekOf: week, now, google })).notified) sent++;
    } catch (err) {
      console.error("[seo watch] send failed:", err instanceof Error ? err.message : err);
    }
  }
  return { sent };
}
