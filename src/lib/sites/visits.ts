import "server-only";
import { clientIp, rateLimited } from "@/lib/rate-limit";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { cleanSource, cleanVisitPath, isBot, summarizeVisits, visitorId, type VisitRow } from "./visits-core";

const DAY = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Which site a slug is, kept for 5 minutes (every page view would read it otherwise). */
const sites = new Map<string, { at: number; site: { id: string; workspace_id: string; status: string } | null }>();
async function siteFor(slug: string) {
  const cached = sites.get(slug);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.site;
  const { data } = await getSupabaseAdmin().from("sites").select("id, workspace_id, status").eq("slug", slug).maybeSingle();
  if (sites.size > 5000) sites.clear();
  sites.set(slug, { at: Date.now(), site: data ?? null });
  return data ?? null;
}

const isMissing = (error: unknown) =>
  isMissingTable(error) || /record_site_visit|PGRST202/.test(JSON.stringify(error ?? ""));

/** Counts one page view (see visits-core.ts). Robots, unknown sites and floods are ignored. */
export async function recordVisit(slug: string, page: string, from: string, request: Request, now = Date.now()) {
  if (!/^[a-z0-9]{16,40}$/.test(slug) || !isAdminConfigured()) return;
  const userAgent = request.headers.get("user-agent") ?? "";
  if (isBot(userAgent)) return;
  const path = page === "-" ? "/" : cleanVisitPath(page);
  if (!path) return;
  const ip = clientIp(request);
  // At most 120 page views a minute from one address to one site, 3000 a minute to one site
  if (rateLimited(`visit:${slug}:${ip}`, 120, 60_000) || rateLimited(`visit:${slug}`, 3000, 60_000)) return;
  const site = await siteFor(slug);
  if (!site || site.status === "disabled") return;
  const day = isoDay(now);
  const { error } = await getSupabaseAdmin().rpc("record_site_visit", {
    p_site: site.id,
    p_workspace: site.workspace_id,
    p_day: day,
    p_path: path,
    p_visitor: visitorId(process.env.SUPABASE_SECRET_KEY ?? "", day, site.id, ip, userAgent),
    p_source: cleanSource(from),
  });
  if (error && isMissing(error)) warnMissingUpdateOnce("Website visitor counts", "site_visit_days");
  else if (error) throw new Error(error.message);
}

/** The last `days` days of one website (today included), for its page in Baba. Null before the database update. */
export async function siteVisits(siteId: string, workspaceId: string, days = 30, now = Date.now()) {
  if (!isAdminConfigured()) return null;
  const from = isoDay(now - (days - 1) * DAY);
  const to = isoDay(now);
  const db = getSupabaseAdmin();
  const [{ data, error }, { count }] = await Promise.all([
    db.from("site_visit_days").select("day, kind, key, views, visitors").eq("site_id", siteId).eq("workspace_id", workspaceId).gte("day", from).lte("day", to).limit(5000),
    db.from("site_form_submissions").select("id", { count: "exact", head: true }).eq("site_id", siteId).eq("workspace_id", workspaceId).gte("created_at", `${from}T00:00:00Z`),
  ]);
  if (error) {
    if (isMissing(error)) warnMissingUpdateOnce("Website visitor counts", "site_visit_days");
    return null;
  }
  return summarizeVisits((data ?? []) as VisitRow[], count ?? 0, { from, to });
}

/** Yesterday, per website of a workspace, for the daily briefing (websites nobody visited are left out). */
export async function visitsYesterday(workspaceId: string, now = Date.now()) {
  if (!isAdminConfigured()) return [];
  const day = isoDay(now - DAY);
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("site_visit_days").select("site_id, day, kind, key, views, visitors").eq("workspace_id", workspaceId).eq("day", day).limit(2000);
  if (error || !data?.length) return [];
  const ids = [...new Set(data.map((r) => r.site_id))];
  const [{ data: names }, { data: forms }] = await Promise.all([
    db.from("sites").select("id, name").in("id", ids),
    db.from("site_form_submissions").select("site_id").eq("workspace_id", workspaceId).gte("created_at", `${day}T00:00:00Z`).lt("created_at", `${isoDay(now)}T00:00:00Z`).limit(1000),
  ]);
  return ids.map((id) => ({
    siteId: id,
    name: names?.find((n) => n.id === id)?.name ?? "Website",
    summary: summarizeVisits(
      data.filter((r) => r.site_id === id) as VisitRow[],
      (forms ?? []).filter((f) => f.site_id === id).length,
      { from: day, to: day },
    ),
  }));
}

/** Who-was-counted rows are only needed on the day itself: removes older ones, and counts older than 400 days. */
export async function pruneVisits(now = Date.now()) {
  if (!isAdminConfigured()) return;
  const db = getSupabaseAdmin();
  const { error } = await db.from("site_visitors").delete().lt("day", isoDay(now - DAY));
  if (error && !isMissing(error)) console.warn("[visits] couldn't tidy up:", error.message);
  await db.from("site_visit_days").delete().lt("day", isoDay(now - 400 * DAY));
}
