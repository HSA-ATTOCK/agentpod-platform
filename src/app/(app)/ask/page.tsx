import type { Metadata } from "next";
import { AskBaba } from "@/components/ask/ask-baba";
import { FillScreen } from "@/components/layout/fill-screen";
import { canManage, requireAppContext } from "@/lib/data/context";
import { listConversations } from "@/lib/data/conversations";
import { readModelPicks } from "@/lib/baba/model-picks";
import { continueChoicesFor, conversationCapCents } from "@/lib/baba/conversations";
import { getStartState } from "@/lib/data/getting-started";
import { babaDefaultModelLabel } from "@/lib/data/pages";
import { Suspense } from "react";
import { AskSkeleton } from "@/components/ui/page-skeleton";

export const metadata: Metadata = { title: "Ask Baba" };

function one(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

async function AskBabaPageContent({ searchParams }: PageProps<"/ask">) {
  const [ctx, params] = await Promise.all([requireAppContext(), searchParams]);
  const [conversations, startState, defaultModel, picks, continueChoices] = await Promise.all([
    listConversations(ctx, 50, one(params.c)),
    getStartState(ctx),
    babaDefaultModelLabel(ctx.supabase),
    readModelPicks(ctx),
    continueChoicesFor(ctx).catch(() => undefined),
  ]);

  return (
    // Fills the screen between the top bar (and any notice banners) and, on phones, the bottom tab bar
    <main className="flex min-h-0 flex-1 overflow-hidden pb-[calc(3.5rem+1px+env(safe-area-inset-bottom))] lg:pb-0">
      <FillScreen />
      <AskBaba
        initialConversations={conversations}
        workspaceId={ctx.workspace.id}
        userId={ctx.user.id}
        canWrite={ctx.workspace.role !== "viewer"}
        canManage={canManage(ctx.workspace.role)}
        initialActiveId={one(params.c)}
        initialPrompt={one(params.prompt)?.slice(0, 20000)}
        workflowId={one(params.workflow)}
        startState={startState}
        defaultModel={defaultModel}
        initialPicks={picks}
        continueChoices={continueChoices}
        chatCapCents={conversationCapCents(ctx)}
      />
    </main>
  );
}

/** Shows a placeholder straight away while this page's data loads. */
export default function AskBabaPage(props: PageProps<"/ask">) {
  return (
    <Suspense fallback={<AskSkeleton />}>
      <AskBabaPageContent {...props} />
    </Suspense>
  );
}
