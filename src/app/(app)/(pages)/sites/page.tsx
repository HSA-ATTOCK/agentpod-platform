import type { Metadata } from "next";
import { Suspense } from "react";
import { WebsitesList } from "@/components/sites/websites-list";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { requireAppContext } from "@/lib/data/context";
import { submissionMeta } from "@/lib/sites/submission-format";
import { listWebsites } from "@/lib/sites/websites";

export const metadata: Metadata = { title: "Websites" };

async function PageContent() {
  const ctx = await requireAppContext();
  const [{ items, vercelProblem }, { data: submissions }] = await Promise.all([
    listWebsites(ctx),
    ctx.supabase.from("site_form_submissions").select("site_id, data").eq("workspace_id", ctx.workspace.id).order("created_at", { ascending: false }).limit(500),
  ]);
  // Orders, bookings and messages from each website that nobody has ticked off yet
  const newMessages: Record<string, number> = {};
  for (const f of submissions ?? []) {
    if (!submissionMeta(f.data as Record<string, string>).doneAt) newMessages[f.site_id] = (newMessages[f.site_id] ?? 0) + 1;
  }
  return <WebsitesList items={items} newMessages={newMessages} vercelProblem={vercelProblem} />;
}

export default function Page() {
  return (
    <div className="space-y-6">
      <PageHeader title="Websites" description="Every website and app Baba built for you, in one place: preview and live links, domains, deploys and files." />
      <Suspense fallback={<PageSkeleton />}>
        <PageContent />
      </Suspense>
    </div>
  );
}
