import "server-only";
import { routes } from "@/config/routes";
import { sendEmail } from "@/lib/email/mailer";
import { babaNoticeEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { notifyInApp } from "@/lib/platform/account";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { chromiumPath } from "@/lib/site-import/render";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { checkLiveSite } from "./live-check";
import { dueLinks, linkNotice, linksToWatch, type CheckResult, type LastCheck, type WatchedLink, type WatchedSite } from "./link-watch-core";
import { formTest, previewUrl } from "./sites";

/**
 * Once a day, every website's links are opened again like a visitor (the same check as after
 * publishing, forms included), because a site can break later: a domain's settings change, a booking
 * page stops, a file goes missing. The workspace's owners and admins are told when a link breaks and
 * when it works again; the website's page shows the last result of each link.
 *
 * Runs from the scheduler every hour, a few links each time (one browser at a time, so a user's own
 * publish never waits long behind it).
 */

const PER_RUN = 4;
const SITE_FIELDS = "id, workspace_id, name, slug, status, current_version, expires_at, production_url, production_version, custom_domain, domain_status";

type SiteRow = WatchedSite & { workspace_id: string; slug: string };

/** Saves a link's result (also called after publishing, so the daily check doesn't repeat it). Never throws. */
export async function recordLinkCheck(site: { id: string; workspace_id: string }, link: Pick<WatchedLink, "kind" | "url">, result: CheckResult, now = Date.now()) {
  if (!isAdminConfigured()) return;
  const { error } = await getSupabaseAdmin()
    .from("site_link_checks")
    .upsert(
      {
        site_id: site.id,
        workspace_id: site.workspace_id,
        url: link.url.replace(/\/+$/, ""),
        kind: link.kind,
        checked_at: new Date(now).toISOString(),
        claimed_at: null,
        ok: result.ok,
        broken: result.broken,
        summary: result.text.slice(0, 4000),
      },
      { onConflict: "site_id,url" },
    );
  if (error && isMissingTable(error)) warnMissingUpdateOnce("Daily website checks", "site_link_checks");
  else if (error) console.error("[sites] couldn't save a link check:", error.message);
}

/** The last check of each of a site's links, for its page in Baba (empty before the first check). */
export async function linkChecksFor(siteId: string, workspaceId: string) {
  if (!isAdminConfigured()) return [];
  const { data, error } = await getSupabaseAdmin()
    .from("site_link_checks")
    .select("url, kind, checked_at, ok, broken, summary")
    .eq("site_id", siteId)
    .eq("workspace_id", workspaceId)
    .not("checked_at", "is", null)
    .order("kind");
  if (error) return [];
  return data ?? [];
}

/** The site's deployments on the workspace's Vercel or Cloudflare account (their main address). */
async function hostedAddresses(workspaceIds: string[]) {
  const byWorkspace = new Map<string, { siteId: string; kind: "vercel" | "cloudflare"; url: string }[]>();
  if (!workspaceIds.length) return byWorkspace;
  const { data } = await getSupabaseAdmin().from("integrations").select("workspace_id, provider, config").in("workspace_id", workspaceIds).in("provider", ["vercel", "cloudflare"]);
  for (const row of data ?? []) {
    const deployments = ((row.config as { deployments?: { siteId?: string; url?: string }[] } | null)?.deployments ?? []).filter((d) => d.siteId && d.url);
    const list = byWorkspace.get(row.workspace_id) ?? [];
    for (const d of deployments) list.push({ siteId: d.siteId!, kind: row.provider as "vercel" | "cloudflare", url: d.url!.startsWith("http") ? d.url! : `https://${d.url}` });
    byWorkspace.set(row.workspace_id, list);
  }
  return byWorkspace;
}

/** Checks the links that are due (see link-watch-core.ts). Returns how many were checked. Never throws. */
export async function checkWebsitesDaily(now = Date.now(), max = PER_RUN) {
  if (!isAdminConfigured() || !chromiumPath()) return 0;
  const db = getSupabaseAdmin();
  try {
    const { data: rows, error: lastError } = await db.from("site_link_checks").select("url, checked_at, claimed_at, ok, broken");
    if (lastError) {
      if (isMissingTable(lastError)) warnMissingUpdateOnce("Daily website checks", "site_link_checks");
      else console.error("[sites] daily check couldn't read the last results:", lastError.message);
      return 0;
    }
    const last = new Map<string, LastCheck & { ok: boolean | null; broken: boolean | null }>((rows ?? []).map((r) => [r.url, r]));
    const { data: sites } = await db.from("sites").select(SITE_FIELDS).neq("status", "disabled").limit(2000);
    const hosted = await hostedAddresses([...new Set((sites ?? []).map((s) => s.workspace_id))]);
    const watched = (sites ?? []).map((site) => ({
      site: site as SiteRow,
      links: linksToWatch(site, previewUrl(site.slug), (hosted.get(site.workspace_id) ?? []).filter((h) => h.siteId === site.id), now),
    }));

    let checked = 0;
    for (const { site, link } of dueLinks(watched, last, now, max)) {
      // Claim it, so another server running the same hourly check leaves it alone
      const claimedAt = new Date().toISOString();
      const before = last.get(link.url);
      if (before) {
        let claim = db.from("site_link_checks").update({ claimed_at: claimedAt }).eq("site_id", site.id).eq("url", link.url);
        claim = before.claimed_at ? claim.eq("claimed_at", before.claimed_at) : claim.is("claimed_at", null);
        const { data: got } = await claim.select("url");
        if (!got?.length) continue;
      } else {
        const { error: insertError } = await db
          .from("site_link_checks")
          .insert({ site_id: site.id, workspace_id: site.workspace_id, url: link.url, kind: link.kind, claimed_at: claimedAt });
        if (insertError) continue; // another server got there first
      }

      const { data: version } = link.version
        ? await db.from("site_versions").select("files").eq("site_id", site.id).eq("version", link.version).maybeSingle()
        : { data: null };
      const result = await checkLiveSite(link.url, ((version?.files as string[] | null) ?? []), undefined, formTest(site.slug));
      if (!result.checked) {
        // No browser result (it stopped or ran out of time): try again next hour, keep the last result
        await db.from("site_link_checks").update({ claimed_at: null }).eq("site_id", site.id).eq("url", link.url);
        continue;
      }
      await recordLinkCheck(site, link, result);
      checked++;
      const notice = linkNotice(site, link, before ?? null, result);
      if (notice) await tellManagers(site, notice);
    }
    return checked;
  } catch (error) {
    console.error("[sites] daily check stopped:", error instanceof Error ? error.message : error);
    return 0;
  }
}

/** The workspace's owners and admins: bell, phone and email. */
async function tellManagers(site: SiteRow, notice: { kind: "broken" | "fixed"; title: string; body: string }) {
  const db = getSupabaseAdmin();
  const { data: managers } = await db.from("workspace_members").select("user_id").eq("workspace_id", site.workspace_id).in("role", ["owner", "admin"]);
  const ids = (managers ?? []).map((m) => m.user_id);
  if (!ids.length) return;
  const link = `${routes.sites}/${site.id}`;
  await notifyInApp(
    ids.map((userId) => ({ userId, workspaceId: site.workspace_id, kind: notice.kind === "broken" ? ("danger" as const) : ("success" as const), title: notice.title, body: notice.body, link })),
  );
  const { data: people } = await db.from("profiles").select("email").in("id", ids);
  await Promise.all((people ?? []).map((p) => sendEmail(babaNoticeEmail({ to: p.email, title: notice.title, message: notice.body, url: `${serverOrigin()}${link}` }))));
}
