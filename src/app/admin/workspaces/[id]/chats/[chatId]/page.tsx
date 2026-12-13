import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Suspense } from "react";
import { AdminTable, Section, Stat, Td } from "@/components/admin/admin-table";
import { AdminTranscript } from "@/components/admin/admin-transcript";
import { LocalTime } from "@/components/ui/local-time";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { routes } from "@/config/routes";
import { formatCents } from "@/lib/format";
import { requirePlatformAdmin } from "@/lib/platform/admin";
import { adminTranscript, withoutTokens } from "@/lib/platform/admin-transcript";
import { getAdminChat, getAdminWorkspace, recordAdminView } from "@/lib/platform/admin-workspace";
import { SupportAccess, type SupportState } from "@/components/admin/support-access";
import { ChatSessionCheck } from "@/components/admin/stuck-chats";
import { supportStatus } from "@/lib/platform/support-access";

export const metadata: Metadata = { title: "Chat" };

async function Content({ params }: PageProps<"/admin/workspaces/[id]/chats/[chatId]">) {
  const [ctx, { id, chatId }] = await Promise.all([requirePlatformAdmin(), params]);
  const [ws, chat, support] = await Promise.all([getAdminWorkspace(ctx, id), getAdminChat(ctx, id, chatId), supportStatus(ctx, id)]);
  if (!ws || !chat) notFound();
  const supportState: SupportState = support ? { kind: "support", expiresAt: support.expiresAt } : ws.members.some((m) => m.userId === ctx.user.id) ? { kind: "member" } : { kind: "none" };
  after(() => recordAdminView(ctx, "admin.chat_viewed", ws.id, { type: "conversation", id: chat.id }));
  const back = `${routes.admin}/workspaces/${ws.id}`;

  return (
    <div className="space-y-6">
      <Link href={`${back}?tab=chats`} className="text-xs text-muted hover:text-foreground">
        ← {ws.name}: all chats
      </Link>
      <PageHeader title={chat.title} description={`Started by ${chat.createdBy ?? "someone who has left"} · your visit is recorded in the Audit log`} />
      <SupportAccess workspaceId={ws.id} chatId={chat.id} workspaceName={ws.name} state={supportState} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Cost" value={formatCents(chat.costCents)} hint={chat.capCents ? `Cap ${formatCents(chat.capCents)}` : "No cap of its own"} />
        <Stat label="Tasks" value={chat.tasks.length} />
        <Stat label="Messages and steps" value={chat.items.length} />
        <Stat label="Status" value={chat.paused ? "Paused" : "Open"} hint={`Started ${new Date(chat.createdAt).toISOString().slice(0, 10)}`} />
      </div>
      <ChatSessionCheck conversationId={chat.id} />
      <Section title="The chat">
        <AdminTranscript entries={adminTranscript(chat.items)} conversationId={chat.id} />
      </Section>
      <Section title="Tasks" description="Each request and what it cost.">
        <AdminTable head={["Request", "Status", "Agents", "Cost", "Started"]} empty={chat.tasks.length ? undefined : "No tasks."}>
          {chat.tasks.map((t) => (
            <tr key={t.id}>
              <Td className="max-w-md text-xs">
                <p className="line-clamp-3">{t.request}</p>
                {t.error && <p className="mt-1 text-danger">{t.error.slice(0, 500)}</p>}
              </Td>
              <Td className="text-xs">{t.status}</Td>
              <Td className="text-xs">{t.agents.join(", ") || "—"}</Td>
              <Td className="text-xs">{formatCents(t.costCents)}</Td>
              <Td className="whitespace-nowrap text-xs">
                <LocalTime iso={t.startedAt} />
              </Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
      {chat.feedback.length > 0 && (
        <Section title="Likes and dislikes">
          <AdminTable head={["Rating", "Note", "When"]}>
            {chat.feedback.map((f, i) => (
              <tr key={i}>
                <Td className="text-xs">{f.rating}</Td>
                <Td className="max-w-md text-xs">{f.note ?? "—"}</Td>
                <Td className="whitespace-nowrap text-xs">
                  <LocalTime iso={f.createdAt} />
                </Td>
              </tr>
            ))}
          </AdminTable>
        </Section>
      )}
      <details className="rounded-card border border-border bg-surface p-4 text-xs">
        <summary className="cursor-pointer font-medium text-muted">Raw data (for debugging; signed tokens and setting values are hidden)</summary>
        <pre className="mt-3 max-h-[600px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-muted">{JSON.stringify(withoutTokens(chat.items), null, 2)}</pre>
      </details>
    </div>
  );
}

/** Admin → Workspaces → a workspace → a chat: the whole chat, read-only. */
export default function AdminChatPage(props: PageProps<"/admin/workspaces/[id]/chats/[chatId]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content {...props} />
    </Suspense>
  );
}
