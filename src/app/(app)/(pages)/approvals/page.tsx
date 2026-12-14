import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { LocalTime } from "@/components/ui/local-time";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { routes } from "@/config/routes";
import { UndoList } from "@/components/approvals/undo-list";
import { listUndos } from "@/lib/baba/undo";
import { requireAppContext } from "@/lib/data/context";

export const metadata: Metadata = { title: "Approvals" };

type Waiting = {
  conversationId: string;
  title: string;
  since: string;
  /** second: needs another owner or admin (two-person approval); mine: the person viewing asked for it. */
  items: { label: string; detail?: string; second?: { mine: boolean } }[];
};

/** "gmail_send_email" -> "Gmail send email" */
function toolLabel(name: string) {
  const words = name.replace(/^mcp__\w+?__/, "").replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

/** The main details of what Baba wants to do (to, subject, amount…), short. */
function inputSummary(input: unknown) {
  if (!input || typeof input !== "object") return undefined;
  const parts = Object.entries(input as Record<string, unknown>)
    .filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))
    .slice(0, 4)
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${String(v).replace(/\s+/g, " ").slice(0, 80)}`);
  return parts.length ? parts.join(" · ") : undefined;
}

async function PageContent() {
  const ctx = await requireAppContext();
  const undos = await listUndos(ctx).catch(() => []);
  const waitingList = await waitingSection(ctx);
  return (
    <div className="space-y-8">
      {waitingList}
      <UndoList initial={undos} />
    </div>
  );
}

async function waitingSection(ctx: Awaited<ReturnType<typeof requireAppContext>>) {
  const ws = ctx.workspace.id;
  const [tools, tasks, seconds] = await Promise.all([
    ctx.supabase
      .from("tool_approvals")
      .select("id, tool_name, input, created_at, conversation_id, conversations (title)")
      .eq("workspace_id", ws)
      .eq("status", "pending")
      .order("created_at", { ascending: true })
      .limit(200),
    ctx.supabase
      .from("tasks")
      .select("id, request, started_at, conversation_id, conversations (title)")
      .eq("workspace_id", ws)
      .eq("status", "needs_approval")
      .order("started_at", { ascending: true })
      .limit(200),
    // Which need a second person (an error before the two-person database update: none do)
    ctx.supabase.from("tool_approvals").select("id, second_person, requested_by").eq("workspace_id", ws).eq("status", "pending").not("second_person", "is", null).limit(200),
  ]);
  const secondById = new Map((seconds.error ? [] : (seconds.data ?? [])).filter((r) => r.second_person).map((r) => [r.id, r.requested_by]));

  // One entry per chat, with everything waiting in it
  const byChat = new Map<string, Waiting>();
  const add = (conversationId: string | null, title: string | undefined, since: string, item: Waiting["items"][number]) => {
    if (!conversationId) return;
    const entry = byChat.get(conversationId) ?? { conversationId, title: title || "Untitled chat", since, items: [] };
    if (since < entry.since) entry.since = since;
    entry.items.push(item);
    byChat.set(conversationId, entry);
  };
  for (const t of tools.data ?? []) {
    add(t.conversation_id, (t.conversations as unknown as { title: string } | null)?.title, t.created_at, {
      label: `Use ${toolLabel(t.tool_name)}`,
      detail: inputSummary(t.input),
      ...(secondById.has(t.id) ? { second: { mine: secondById.get(t.id) === ctx.user.id } } : {}),
    });
  }
  for (const t of tasks.data ?? []) {
    const chat = t.conversation_id ? byChat.get(t.conversation_id) : undefined;
    // The task is waiting because of the tool request already listed: don't list it twice
    if (chat) continue;
    add(t.conversation_id, (t.conversations as { title: string } | null)?.title, t.started_at, { label: "Baba is waiting for your go-ahead", detail: t.request.replace(/\s+/g, " ").slice(0, 160) });
  }
  const waiting = [...byChat.values()].sort((a, b) => a.since.localeCompare(b.since));
  const canDecide = ctx.workspace.role !== "viewer";

  if (tools.error || tasks.error) {
    return <p className="text-sm text-danger">Couldn&apos;t load what&apos;s waiting. Please reload the page.</p>;
  }
  if (!waiting.length) {
    return <EmptyState icon={ShieldCheck} title="Nothing is waiting for approval" description="When Baba wants to do something that needs a yes first (send an email, change a record, spend more), it shows here." />;
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        {waiting.length} chat{waiting.length === 1 ? " is" : "s are"} waiting, oldest first.
        {canDecide ? " Open one to approve or decline." : " A member, admin or owner needs to approve these; viewers can't."}
      </p>
      <ul className="space-y-3">
        {waiting.map((w) => (
          <li key={w.conversationId}>
            <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1.5">
                <p className="truncate text-sm font-semibold text-foreground">{w.title}</p>
                <p className="text-xs text-subtle">
                  Waiting since <LocalTime iso={w.since} />
                </p>
                <ul className="space-y-1">
                  {w.items.map((item, i) => (
                    <li key={i} className="text-sm text-foreground">
                      {item.label}
                      {item.second && (
                        <span className="ml-2 inline-flex align-middle">
                          <Badge tone="warning">Needs a second person</Badge>
                        </span>
                      )}
                      {item.detail && <span className="block text-xs text-muted">{item.detail}</span>}
                      {item.second?.mine && <span className="block text-xs text-muted">You asked for this, so another owner or admin has to approve it.</span>}
                    </li>
                  ))}
                </ul>
              </div>
              <ButtonLink href={`${routes.ask}?c=${w.conversationId}`} variant={canDecide ? "primary" : "secondary"} size="sm" className="self-start">
                {canDecide ? "Review in chat" : "Open chat"}
              </ButtonLink>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Page() {
  return (
    <div className="space-y-6">
      <PageHeader title="Approvals" description="Everything Baba is waiting for a yes on, across all chats in this workspace." />
      <Suspense fallback={<PageSkeleton />}>
        <PageContent />
      </Suspense>
    </div>
  );
}
