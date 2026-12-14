import { ArrowLeft, ExternalLink, MessageSquare } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SiteManager, type SiteRow } from "@/components/pages/sites-view";
import { BookingsPanel } from "@/components/sites/bookings-panel";
import { CloudflarePanel } from "@/components/sites/cloudflare-panel";
import { ClientReviewCard } from "@/components/sites/client-review-card";
import { CompareVersionsCard } from "@/components/sites/compare-versions-card";
import { ScheduledChangesCard } from "@/components/sites/scheduled-changes-card";
import { DomainEmailCard } from "@/components/sites/domain-email-card";
import { LanguagesCard } from "@/components/sites/languages-card";
import { SeoCheckCard } from "@/components/sites/seo-check-card";
import { LinkChecksCard } from "@/components/sites/link-checks-card";
import { N8nFormCard } from "@/components/sites/n8n-form-card";
import { VisitorsCard } from "@/components/sites/visitors-card";
import { VercelPanel } from "@/components/sites/vercel-panel";
import { WebsiteFiles } from "@/components/sites/website-files";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { routes } from "@/config/routes";
import { siteBookingsView } from "@/lib/bookings/bookings";
import { canManage, requireAppContext } from "@/lib/data/context";
import { isProductionConfigured } from "@/lib/sites/production";
import { previewUrl } from "@/lib/sites/sites";
import { cloudflareWebsite } from "@/lib/integrations/cloudflare-website";
import { websitePageData } from "@/lib/sites/website-page";
import { isAdminConfigured } from "@/lib/supabase/admin";

export const metadata: Metadata = { title: "Website" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function PageContent({ params }: PageProps<"/sites/[id]">) {
  const [ctx, { id }] = await Promise.all([requireAppContext(), params]);
  if (!UUID.test(id)) notFound();
  const { data: s } = await ctx.supabase
    .from("sites")
    .select(
      "id, name, slug, status, current_version, expires_at, conversation_id, production_url, production_version, published_at, custom_domain, domain_status, domain_records, updated_at, site_versions (version, note, created_at, file_count)",
    )
    .eq("id", id)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
  if (!s) notFound();
  // Bookings are server-only data: read for this workspace's own website (checked just above)
  const [{ data: submissions }, page, bookings] = await Promise.all([
    ctx.supabase.from("site_form_submissions").select("id, form_name, data, created_at").eq("site_id", s.id).eq("workspace_id", ctx.workspace.id).order("created_at", { ascending: false }).limit(500),
    websitePageData(ctx, (items) => items.find((i) => i.kind === "site" && i.id === s.id), s),
    isAdminConfigured() ? siteBookingsView(ctx.workspace.id, s.id).catch(() => null) : null,
  ]);
  const now = new Date().toISOString();
  const site: SiteRow = {
    id: s.id,
    name: s.name,
    url: previewUrl(s.slug),
    status: s.status,
    currentVersion: s.current_version,
    expiresAt: s.expires_at,
    expired: s.expires_at < now,
    conversationId: s.conversation_id,
    productionUrl: s.production_url,
    productionVersion: s.production_version,
    customDomain: s.custom_domain,
    domainStatus: s.domain_status,
    domainRecords: (s.domain_records as { type: string; name: string; value: string; purpose: string }[] | null) ?? [],
    submissions: (submissions ?? []).map((f) => ({ id: f.id, form: f.form_name, data: f.data as Record<string, string>, createdAt: f.created_at })),
    versions: (s.site_versions ?? [])
      .map((v) => ({ version: v.version, note: v.note, createdAt: v.created_at, fileCount: v.file_count }))
      .sort((a, b) => b.version - a.version),
  };
  const manage = canManage(ctx.workspace.role);
  const live = page?.vercel.find((v) => v.data.status === "ok" && v.data.liveUrls.length)?.data;
  const cloudflare = page?.item.cloudflare ?? null;
  const cloudflareData = cloudflare ? await cloudflareWebsite(ctx, cloudflare.worker) : null;
  const liveUrl = (live?.status === "ok" ? live.liveUrls[0] : null) ?? cloudflare?.urls[0] ?? s.production_url;
  const hosts = [page?.item.vercelProjects.length ? `on Vercel (${page.item.vercelProjects.join(", ")})` : "", cloudflare ? `on Cloudflare (${cloudflare.worker})` : ""].filter(Boolean);

  return (
    <>
      <PageHeader
        title={s.name}
        description={hosts.length ? `Website on Baba and ${hosts.join(" and ")}` : "Website on Baba"}
        actions={
          <>
            {liveUrl && (
              <ButtonLink href={liveUrl} target="_blank" rel="noopener noreferrer" size="sm">
                <ExternalLink aria-hidden="true" className="size-3.5" /> Open live site
              </ButtonLink>
            )}
            {s.conversation_id && (
              <ButtonLink href={`${routes.ask}?c=${s.conversation_id}`} size="sm" variant="secondary">
                <MessageSquare aria-hidden="true" className="size-3.5" /> Open the chat
              </ButtonLink>
            )}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="space-y-4">
          {page?.vercel.map((v) => (
            <VercelPanel key={v.project} project={v.project} initial={v.data} canManage={manage} names={page.names} />
          ))}
          {cloudflare && cloudflareData && page && (
            <CloudflarePanel worker={cloudflare.worker} initial={cloudflareData} canManage={manage} names={page.names} conversationId={s.conversation_id} />
          )}
          {!page?.vercel.length && !cloudflare && (
            <Card className="p-4 text-sm text-muted">
              Not live on your own hosting yet. To put it live on your Cloudflare or Vercel account, ask Baba in{" "}
              {s.conversation_id ? (
                <Link href={`${routes.ask}?c=${s.conversation_id}`} className="text-accent hover:underline">
                  the chat
                </Link>
              ) : (
                "a chat"
              )}
              : &quot;Put this website on Cloudflare&quot; (or Vercel).
            </Card>
          )}
          <Suspense fallback={null}>
            <VisitorsCard siteId={s.id} workspaceId={ctx.workspace.id} />
          </Suspense>
          <Suspense fallback={null}>
            <LinkChecksCard siteId={s.id} workspaceId={ctx.workspace.id} />
          </Suspense>
          {isAdminConfigured() && <ClientReviewCard siteId={s.id} siteName={s.name} />}
          <DomainEmailCard domain={s.custom_domain ? s.custom_domain.replace(/^www\./, "") : null} />
          {isAdminConfigured() && site.versions.length > 0 && <SeoCheckCard siteId={s.id} />}
          {isAdminConfigured() && site.versions.length > 0 && <LanguagesCard siteId={s.id} />}
          {isAdminConfigured() && site.versions.length > 1 && <CompareVersionsCard siteId={s.id} versions={site.versions.map((v) => ({ version: v.version, note: v.note }))} />}
          {isAdminConfigured() && site.versions.length > 0 && <ScheduledChangesCard siteId={s.id} versions={site.versions.map((v) => ({ version: v.version, note: v.note }))} />}
          {isAdminConfigured() && (
            <Suspense fallback={null}>
              <N8nFormCard siteId={s.id} workspaceId={ctx.workspace.id} siteName={s.name} />
            </Suspense>
          )}
          <BookingsPanel siteId={s.id} view={bookings} canManage={manage} conversationId={s.conversation_id} />
          <Suspense fallback={<Card className="p-4 text-sm text-muted">Loading files…</Card>}>
            <WebsiteFiles ctx={ctx} conversationIds={page?.conversationIds ?? (s.conversation_id ? [s.conversation_id] : [])} />
          </Suspense>
        </div>
        <SiteManager site={site} canManage={manage} productionAvailable={isProductionConfigured()} />
      </div>
    </>
  );
}

export default function Page(props: PageProps<"/sites/[id]">) {
  return (
    <div className="space-y-6">
      <Link href={routes.sites} className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft aria-hidden="true" className="size-4" /> Websites
      </Link>
      <Suspense fallback={<PageSkeleton />}>
        <PageContent {...props} />
      </Suspense>
    </div>
  );
}
