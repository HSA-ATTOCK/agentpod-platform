import type { Metadata } from "next";
import { WorkflowsView } from "@/components/pages/workflows-view";
import { canManage, requireAppContext } from "@/lib/data/context";
import { getWorkspaceSettings, listWorkflows } from "@/lib/data/pages";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { workflowPrefill } from "@/lib/workflows/from-chat";

export const metadata: Metadata = { title: "Workflows" };

async function PageContent({ searchParams }: PageProps<"/workflows">) {
  const [ctx, params] = await Promise.all([requireAppContext(), searchParams]);
  // "Make it a workflow" from a chat: open a new workflow filled in from it
  const prefill = workflowPrefill({ get: (name) => (typeof params[name] === "string" ? (params[name] as string) : null) });
  const [workflows, settings] = await Promise.all([listWorkflows(ctx), getWorkspaceSettings(ctx)]);
  return (
    <WorkflowsView
      workflows={workflows}
      workspaceId={ctx.workspace.id}
      userId={ctx.user.id}
      canWrite={ctx.workspace.role !== "viewer"}
      canManageAll={canManage(ctx.workspace.role)}
      timeZone={settings.timezone || "UTC"}
      prefill={ctx.workspace.role !== "viewer" ? (prefill ?? undefined) : undefined}
    />
  );
}

/** Shows a placeholder straight away while this page's data loads. */
export default function Page(props: PageProps<"/workflows">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PageContent {...props} />
    </Suspense>
  );
}
