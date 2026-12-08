import { ArrowLeft, ExternalLink, MessageSquare } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { VercelPanel } from "@/components/sites/vercel-panel";
import { WebsiteFiles } from "@/components/sites/website-files";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { routes } from "@/config/routes";
import { canManage, requireAppContext } from "@/lib/data/context";
import { projectName } from "@/lib/integrations/vercel-api";
import { siteForProject, websitePageData } from "@/lib/sites/website-page";

export const metadata: Metadata = { title: "App on Vercel" };

/** An app (or website) Baba put on the workspace's Vercel account that isn't a Baba website (those redirect to their own page). */
async function PageContent({ params }: PageProps<"/sites/vercel/[project]">) {
  const [ctx, raw] = await Promise.all([requireAppContext(), params]);
  const project = decodeURIComponent(raw.project);
  if (!project || projectName(project) !== project) notFound();
  // A project made from one of Baba's websites is managed on that website's page
  const siteId = await siteForProject(ctx, project);
  if (siteId) redirect(`${routes.sites}/${siteId}`);
  const page = await websitePageData(ctx, (items) => items.find((i) => i.kind === "app" && i.id === project));
  if (!page) notFound();
  const vercel = page.vercel[0];
  const liveUrl = vercel?.data.status === "ok" ? vercel.data.liveUrls[0] : page.item.liveUrls[0];
  const chat = page.conversationIds[0];

  return (
    <>
      <PageHeader
        title={page.item.name}
        description={`App on your Vercel account (project ${project})`}
        actions={
          <>
            {liveUrl && (
              <ButtonLink href={liveUrl} target="_blank" rel="noopener noreferrer" size="sm">
                <ExternalLink aria-hidden="true" className="size-3.5" /> Open live app
              </ButtonLink>
            )}
            {chat && (
              <ButtonLink href={`${routes.ask}?c=${chat}`} size="sm" variant="secondary">
                <MessageSquare aria-hidden="true" className="size-3.5" /> Open the chat
              </ButtonLink>
            )}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {vercel ? <VercelPanel project={project} initial={vercel.data} canManage={canManage(ctx.workspace.role)} names={page.names} /> : <Card className="p-4 text-sm text-muted">Nothing on Vercel.</Card>}
        <Suspense fallback={<Card className="p-4 text-sm text-muted">Loading files…</Card>}>
          <WebsiteFiles ctx={ctx} conversationIds={page.conversationIds} />
        </Suspense>
      </div>
    </>
  );
}

export default function Page(props: PageProps<"/sites/vercel/[project]">) {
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
