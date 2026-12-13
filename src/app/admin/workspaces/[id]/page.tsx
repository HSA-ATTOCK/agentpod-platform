import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Suspense, type ReactNode } from "react";
import { AdminTable, Section, Stat, Td } from "@/components/admin/admin-table";
import { Badge } from "@/components/ui/badge";
import { inputClasses } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { routes } from "@/config/routes";
import { formatCents } from "@/lib/format";
import { requirePlatformAdmin, type AdminContext } from "@/lib/platform/admin";
import { adminFileUrl } from "@/lib/platform/admin-transcript";
import {
  adminActivity,
  adminAutomations,
  adminConnections,
  adminFiles,
  adminKnowledge,
  adminWebsites,
  getAdminWorkspace,
  listAdminChats,
  recordAdminView,
  type AdminWorkspaceDetail,
} from "@/lib/platform/admin-workspace";
import { cn } from "@/lib/utils";
import { SupportAccess, type SupportState } from "@/components/admin/support-access";
import { supportStatus } from "@/lib/platform/support-access";

export const metadata: Metadata = { title: "Workspace" };

const TABS = [
  ["chats", "Chats"],
  ["people", "People"],
  ["connections", "Connections"],
  ["websites", "Websites"],
  ["automations", "Workflows & agents"],
  ["knowledge", "Knowledge & memory"],
  ["files", "Files"],
  ["activity", "Activity"],
] as const;
type Tab = (typeof TABS)[number][0];

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Content({ params, searchParams }: PageProps<"/admin/workspaces/[id]">) {
  const [ctx, { id }, query] = await Promise.all([requirePlatformAdmin(), params, searchParams]);
  const ws = await getAdminWorkspace(ctx, id);
  if (!ws) notFound();
  after(() => recordAdminView(ctx, "admin.workspace_viewed", ws.id));
  const tab: Tab = TABS.find(([key]) => key === one(query.tab))?.[0] ?? "chats";
  const base = `${routes.admin}/workspaces/${ws.id}`;
  const owner = ws.members.find((m) => m.role === "owner");
  const support = await supportStatus(ctx, ws.id);
  const supportState: SupportState = support ? { kind: "support", expiresAt: support.expiresAt } : ws.members.some((m) => m.userId === ctx.user.id) ? { kind: "member" } : { kind: "none" };

  return (
    <div className="space-y-6">
      <Link href={`${routes.admin}/workspaces`} className="text-xs text-muted hover:text-foreground">
        ← All workspaces
      </Link>
      <PageHeader title={ws.name} description={`Owner: ${owner?.email ?? "none"} · your visits are recorded in the Audit log`} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Chats" value={ws.chats} />
        <Stat label="People" value={ws.members.length} />
        <Stat label="Spent this month" value={formatCents(ws.spendMonthCents)} hint={`Their own limit: $${ws.ownMonthlyLimitUsd}/month`} />
        <Stat label="Spent in all" value={formatCents(ws.spendTotalCents)} hint={`Created ${new Date(ws.createdAt).toISOString().slice(0, 10)}`} />
      </div>
      <SupportAccess workspaceId={ws.id} workspaceName={ws.name} state={supportState} />
      <nav aria-label="Workspace sections" className="flex gap-1 overflow-x-auto border-b border-border pb-2">
        {TABS.map(([key, label]) => (
          <Link
            key={key}
            href={`${base}?tab=${key}`}
            aria-current={tab === key ? "page" : undefined}
            className={cn(
              "shrink-0 rounded-control px-3 py-1.5 text-sm font-medium",
              tab === key ? "bg-accent/10 text-accent" : "text-muted hover:bg-surface-raised hover:text-foreground",
            )}
          >
            {label}
          </Link>
        ))}
      </nav>
      <Suspense fallback={<PageSkeleton />}>
        <TabContent ctx={ctx} ws={ws} tab={tab} base={base} q={one(query.q)} page={Math.max(0, Number(one(query.page)) || 0)} />
      </Suspense>
    </div>
  );
}

async function TabContent({ ctx, ws, tab, base, q, page }: { ctx: AdminContext; ws: AdminWorkspaceDetail; tab: Tab; base: string; q?: string; page: number }) {
  switch (tab) {
    case "chats":
      return <Chats ctx={ctx} ws={ws} base={base} q={q} page={page} />;
    case "people":
      return <People ws={ws} />;
    case "connections":
      return <Connections ctx={ctx} ws={ws} />;
    case "websites":
      return <Websites ctx={ctx} ws={ws} base={base} />;
    case "automations":
      return <Automations ctx={ctx} ws={ws} />;
    case "knowledge":
      return <Knowledge ctx={ctx} ws={ws} />;
    case "files":
      return <Files ctx={ctx} ws={ws} base={base} />;
    case "activity":
      return <Activity ctx={ctx} ws={ws} base={base} />;
  }
}

const chatLink = (base: string, chatId: string | null, children: ReactNode) =>
  chatId ? (
    <Link href={`${base}/chats/${chatId}`} className="text-accent hover:underline">
      {children}
    </Link>
  ) : (
    children
  );

async function Chats({ ctx, ws, base, q, page }: { ctx: AdminContext; ws: AdminWorkspaceDetail; base: string; q?: string; page: number }) {
  const { chats, more } = await listAdminChats(ctx, ws.id, { q, page });
  const pageLink = (p: number) => `${base}?tab=chats&page=${p}${q ? `&q=${encodeURIComponent(q)}` : ""}`;
  return (
    <div className="space-y-3">
      <form action={base} className="flex gap-2">
        <input type="hidden" name="tab" value="chats" />
        <div className="w-80 max-w-full">
          <input name="q" defaultValue={q} placeholder="Search chat titles" aria-label="Search chat titles" className={inputClasses} />
        </div>
      </form>
      <AdminTable head={["Chat", "Started by", "Last activity", "Cost"]} empty={chats.length ? undefined : q ? "No chats match." : "No chats yet."}>
        {chats.map((c) => (
          <tr key={c.id}>
            <Td>
              {chatLink(base, c.id, <span className="font-medium">{c.title}</span>)}
              {c.paused && (
                <Badge tone="warning" className="ml-2">
                  Paused at cap
                </Badge>
              )}
            </Td>
            <Td className="text-xs">{c.createdBy ?? "—"}</Td>
            <Td className="whitespace-nowrap text-xs">
              <LocalTime iso={c.updatedAt} />
            </Td>
            <Td className="text-xs">{formatCents(c.costCents)}</Td>
          </tr>
        ))}
      </AdminTable>
      <div className="flex gap-3 text-sm">
        {page > 0 && (
          <Link href={pageLink(page - 1)} className="text-accent hover:underline">
            ← Newer
          </Link>
        )}
        {more && (
          <Link href={pageLink(page + 1)} className="text-accent hover:underline">
            Older →
          </Link>
        )}
      </div>
    </div>
  );
}

function People({ ws }: { ws: AdminWorkspaceDetail }) {
  return (
    <div className="space-y-6">
      <AdminTable head={["Person", "Role", "Joined"]} empty={ws.members.length ? undefined : "Nobody is in this workspace."}>
        {ws.members.map((m) => (
          <tr key={m.userId}>
            <Td>
              <p className="font-medium">{m.name ?? m.email}</p>
              {m.name && <p className="text-xs text-muted">{m.email}</p>}
            </Td>
            <Td className="text-xs capitalize">{m.role}</Td>
            <Td className="whitespace-nowrap text-xs">
              <LocalTime iso={m.joinedAt} format="date" />
            </Td>
          </tr>
        ))}
      </AdminTable>
      <Section title="Invitations">
        <AdminTable head={["Email", "Role", "Status", "Sent"]} empty={ws.invites.length ? undefined : "No invitations."}>
          {ws.invites.map((i, n) => (
            <tr key={`${i.email}-${n}`}>
              <Td className="text-xs">{i.email}</Td>
              <Td className="text-xs capitalize">{i.role}</Td>
              <Td className="text-xs">{i.status}</Td>
              <Td className="whitespace-nowrap text-xs">
                <LocalTime iso={i.createdAt} format="date" />
              </Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
    </div>
  );
}

async function Connections({ ctx, ws }: { ctx: AdminContext; ws: AdminWorkspaceDetail }) {
  const rows = await adminConnections(ctx, ws.id);
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">Keys, tokens and passwords are never shown here: they stay locked on the server.</p>
      <AdminTable head={["Service", "Account", "Status", "Connected by", "Since"]} empty={rows.length ? undefined : "No connections."}>
        {rows.map((r) => (
          <tr key={r.id}>
            <Td>
              <p className="font-medium capitalize">{r.provider}</p>
              {r.label && <p className="text-xs text-muted">{r.label}</p>}
            </Td>
            <Td className="text-xs">
              {r.accountEmail ?? "—"}
              {r.scopes.length > 0 && <p className="text-[11px] text-subtle">{r.scopes.join(", ").slice(0, 200)}</p>}
            </Td>
            <Td className="text-xs">{r.status}</Td>
            <Td className="text-xs">{r.connectedBy ?? "—"}</Td>
            <Td className="whitespace-nowrap text-xs">
              <LocalTime iso={r.createdAt} format="date" />
            </Td>
          </tr>
        ))}
      </AdminTable>
    </div>
  );
}

async function Websites({ ctx, ws, base }: { ctx: AdminContext; ws: AdminWorkspaceDetail; base: string }) {
  const sites = await adminWebsites(ctx, ws.id);
  return (
    <AdminTable head={["Website", "Status", "Versions", "Live at", "Form entries"]} empty={sites.length ? undefined : "No websites."}>
      {sites.map((s) => (
        <tr key={s.id}>
          <Td>
            <p className="font-medium">{s.name}</p>
            <p className="text-xs text-muted">
              <a href={`/preview/${s.slug}`} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                Preview
              </a>
              {s.conversation_id && <> · {chatLink(base, s.conversation_id, "its chat")}</>}
            </p>
          </Td>
          <Td className="text-xs">{s.status}</Td>
          <Td className="text-xs">
            Version {s.current_version}
            {s.production_version ? ` (live: ${s.production_version})` : ""}
          </Td>
          <Td className="text-xs">{s.custom_domain ?? s.production_url ?? "—"}</Td>
          <Td className="text-xs">{s.submissions}</Td>
        </tr>
      ))}
    </AdminTable>
  );
}

async function Automations({ ctx, ws }: { ctx: AdminContext; ws: AdminWorkspaceDetail }) {
  const { workflows, agents } = await adminAutomations(ctx, ws.id);
  return (
    <div className="space-y-6">
      <Section title="Workflows">
        <AdminTable head={["Workflow", "When", "Instruction", "Cap"]} empty={workflows.length ? undefined : "No workflows."}>
          {workflows.map((w) => (
            <tr key={w.id}>
              <Td>
                <p className="font-medium">{w.name}</p>
                <p className="text-xs text-muted">{w.enabled ? "On" : "Off"}</p>
              </Td>
              <Td className="text-xs">
                {w.frequency}
                {w.time_of_day ? ` at ${w.time_of_day}` : ""}
              </Td>
              <Td className="max-w-md text-xs">
                <p className="whitespace-pre-wrap">{w.instruction}</p>
                {Array.isArray(w.steps) && w.steps.length > 0 && <p className="text-subtle">{w.steps.length} steps</p>}
              </Td>
              <Td className="text-xs">${Number(w.cap_usd)}</Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
      <Section title="Custom agents">
        <AdminTable head={["Agent", "Model", "Instructions", "Runs"]} empty={agents.length ? undefined : "No custom agents."}>
          {agents.map((a) => (
            <tr key={a.id}>
              <Td>
                <p className="font-medium">{a.name}</p>
                <p className="text-xs text-muted">
                  {a.enabled ? "On" : "Off"}
                  {a.web_access ? " · web access" : ""}
                </p>
              </Td>
              <Td className="text-xs">
                {a.provider ? `${a.provider} · ` : ""}
                {a.model}
              </Td>
              <Td className="max-w-md text-xs">
                <details>
                  <summary className="cursor-pointer text-muted">{a.description || "Show instructions"}</summary>
                  <p className="mt-1 whitespace-pre-wrap">{a.instructions}</p>
                </details>
              </Td>
              <Td className="text-xs">{a.runs}</Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
    </div>
  );
}

async function Knowledge({ ctx, ws }: { ctx: AdminContext; ws: AdminWorkspaceDetail }) {
  const { documents, memory } = await adminKnowledge(ctx, ws.id);
  return (
    <div className="space-y-6">
      <Section title="Knowledge documents">
        <AdminTable head={["Document", "File", "Size", "Added"]} empty={documents.length ? undefined : "No documents."}>
          {documents.map((d) => (
            <tr key={d.id}>
              <Td className="font-medium">{d.title}</Td>
              <Td className="text-xs">{d.file_name ?? "—"}</Td>
              <Td className="text-xs">{d.char_count.toLocaleString("en-GB")} characters</Td>
              <Td className="whitespace-nowrap text-xs">
                <LocalTime iso={d.created_at} format="date" />
              </Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
      <Section title="Memory">
        <AdminTable head={["What Baba remembers", "Kind", "Added"]} empty={memory.length ? undefined : "Nothing remembered."}>
          {memory.map((m) => (
            <tr key={m.id}>
              <Td className="max-w-xl whitespace-pre-wrap text-xs">{m.content}</Td>
              <Td className="text-xs">{m.category}</Td>
              <Td className="whitespace-nowrap text-xs">
                <LocalTime iso={m.created_at} format="date" />
              </Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
    </div>
  );
}

async function Files({ ctx, ws, base }: { ctx: AdminContext; ws: AdminWorkspaceDetail; base: string }) {
  const files = await adminFiles(ctx, ws.id);
  return (
    <AdminTable head={["File", "Kind", "Size", "Chat", "Made"]} empty={files.length ? undefined : "No files."}>
      {files.map((f) => (
        <tr key={f.id}>
          <Td>
            {f.conversation_id ? (
              <a href={adminFileUrl(f.claude_file_id, f.conversation_id)} className="font-medium text-accent hover:underline">
                {f.name}
              </a>
            ) : (
              <span className="font-medium">{f.name}</span>
            )}
          </Td>
          <Td className="text-xs">{f.kind}</Td>
          <Td className="text-xs">{(f.size_bytes / 1024).toFixed(0)} KB</Td>
          <Td className="text-xs">{chatLink(base, f.conversation_id, "Open chat")}</Td>
          <Td className="whitespace-nowrap text-xs">
            <LocalTime iso={f.created_at} />
          </Td>
        </tr>
      ))}
    </AdminTable>
  );
}

async function Activity({ ctx, ws, base }: { ctx: AdminContext; ws: AdminWorkspaceDetail; base: string }) {
  const { tasks, approvals, audit } = await adminActivity(ctx, ws.id);
  return (
    <div className="space-y-6">
      <Section title="Tasks" description="The latest 200.">
        <AdminTable head={["Task", "Status", "Agents", "Cost", "Started"]} empty={tasks.length ? undefined : "No tasks."}>
          {tasks.map((t) => (
            <tr key={t.id}>
              <Td className="max-w-md text-xs">
                {chatLink(base, t.conversation_id, <span className="line-clamp-2">{t.request}</span>)}
                {t.error && <p className="mt-1 text-danger">{t.error.slice(0, 300)}</p>}
              </Td>
              <Td className="text-xs">{t.status}</Td>
              <Td className="text-xs">{(t.agents ?? []).join(", ") || "—"}</Td>
              <Td className="text-xs">{formatCents(t.cost_cents ?? 0)}</Td>
              <Td className="whitespace-nowrap text-xs">
                <LocalTime iso={t.started_at} />
              </Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
      <Section title="Approvals">
        <AdminTable head={["Step", "Status", "Asked"]} empty={approvals.length ? undefined : "No approvals."}>
          {approvals.map((a) => (
            <tr key={a.id}>
              <Td className="text-xs">{chatLink(base, a.conversation_id, a.tool_name)}</Td>
              <Td className="text-xs">{a.status}</Td>
              <Td className="whitespace-nowrap text-xs">
                <LocalTime iso={a.created_at} />
              </Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
      <Section title="The workspace's audit log">
        <AdminTable head={["When", "Who", "Action"]} empty={audit.length ? undefined : "Nothing recorded."}>
          {audit.map((r) => (
            <tr key={r.id}>
              <Td className="whitespace-nowrap text-xs">
                <LocalTime iso={r.created_at} />
              </Td>
              <Td className="text-xs">{r.actor_email ?? "system"}</Td>
              <Td className="font-mono text-xs">{r.action}</Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
    </div>
  );
}

/** Admin → Workspaces → one workspace: its chats and everything else in it, read-only. */
export default function AdminWorkspacePage(props: PageProps<"/admin/workspaces/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content {...props} />
    </Suspense>
  );
}
