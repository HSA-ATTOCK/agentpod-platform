import "server-only";
import type { ChatItem } from "@/types/chat";
import { audit } from "./account";
import type { AdminContext } from "./admin";

/**
 * Admin → Workspaces → open one: everything in a customer's workspace, read-only, for the platform
 * admin. Read with Baba's server key after requirePlatformAdmin, so every query here names the
 * workspace itself. The table of stored keys and tokens is never read, and a connection's settings
 * (config) are left out.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (id: string | undefined | null): id is string => Boolean(id && UUID.test(id));

const PAGE = 50;

export type AdminWorkspaceDetail = {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  ownMonthlyLimitUsd: number;
  ownTaskCapUsd: number;
  members: { userId: string; email: string; name: string | null; role: string; joinedAt: string }[];
  invites: { email: string; role: string; status: string; createdAt: string; expiresAt: string | null }[];
  chats: number;
  spendMonthCents: number;
  spendTotalCents: number;
};

function monthStart() {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

export async function getAdminWorkspace(ctx: AdminContext, id: string): Promise<AdminWorkspaceDetail | null> {
  if (!isId(id)) return null;
  const { data: ws } = await ctx.db.from("workspaces").select("id, name, slug, created_at, monthly_limit_usd, task_cap_usd").eq("id", id).maybeSingle();
  if (!ws) return null;
  const [{ data: members }, { data: invites }, { count: chats }, { data: tasks }] = await Promise.all([
    ctx.db.from("workspace_members").select("user_id, role, created_at").eq("workspace_id", id).order("created_at", { ascending: true }),
    ctx.db.from("workspace_invites").select("email, role, status, created_at, expires_at").eq("workspace_id", id).order("created_at", { ascending: false }).limit(100),
    ctx.db.from("conversations").select("id", { count: "exact", head: true }).eq("workspace_id", id),
    ctx.db.from("tasks").select("cost_cents, started_at").eq("workspace_id", id).limit(50_000),
  ]);
  const userIds = (members ?? []).map((m) => m.user_id);
  const { data: profiles } = userIds.length ? await ctx.db.from("profiles").select("id, email, full_name").in("id", userIds) : { data: [] };
  const profile = new Map((profiles ?? []).map((p) => [p.id, p]));
  const since = monthStart();
  return {
    id: ws.id,
    name: ws.name,
    slug: ws.slug,
    createdAt: ws.created_at,
    ownMonthlyLimitUsd: Number(ws.monthly_limit_usd),
    ownTaskCapUsd: Number(ws.task_cap_usd),
    members: (members ?? []).map((m) => ({
      userId: m.user_id,
      email: profile.get(m.user_id)?.email ?? "(account deleted)",
      name: profile.get(m.user_id)?.full_name || null,
      role: m.role,
      joinedAt: m.created_at,
    })),
    invites: (invites ?? []).map((i) => ({ email: i.email, role: i.role, status: i.status, createdAt: i.created_at, expiresAt: i.expires_at })),
    chats: chats ?? 0,
    spendMonthCents: (tasks ?? []).filter((t) => t.started_at >= since).reduce((s, t) => s + (t.cost_cents ?? 0), 0),
    spendTotalCents: (tasks ?? []).reduce((s, t) => s + (t.cost_cents ?? 0), 0),
  };
}

export type AdminChatRow = { id: string; title: string; createdBy: string | null; createdAt: string; updatedAt: string; costCents: number; paused: boolean };

/** The workspace's chats, newest activity first, 50 a page; `q` searches the titles. */
export async function listAdminChats(ctx: AdminContext, workspaceId: string, { q, page = 0 }: { q?: string; page?: number }) {
  if (!isId(workspaceId)) return { chats: [] as AdminChatRow[], more: false };
  let query = ctx.db.from("conversations").select("id, title, created_by, created_at, updated_at, cost_cents, paused").eq("workspace_id", workspaceId);
  const search = q?.trim().slice(0, 100).replace(/[%_\\]/g, (c) => `\\${c}`);
  if (search) query = query.ilike("title", `%${search}%`);
  const { data } = await query.order("updated_at", { ascending: false }).range(page * PAGE, page * PAGE + PAGE);
  const rows = data ?? [];
  const creators = [...new Set(rows.map((r) => r.created_by).filter((id): id is string => Boolean(id)))];
  const { data: profiles } = creators.length ? await ctx.db.from("profiles").select("id, email").in("id", creators) : { data: [] };
  const email = new Map((profiles ?? []).map((p) => [p.id, p.email]));
  return {
    chats: rows.slice(0, PAGE).map((r) => ({
      id: r.id,
      title: r.title || "Untitled chat",
      createdBy: r.created_by ? (email.get(r.created_by) ?? null) : null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      costCents: r.cost_cents ?? 0,
      paused: Boolean(r.paused),
    })),
    more: rows.length > PAGE,
  };
}

export type AdminChat = {
  id: string;
  title: string;
  createdBy: string | null;
  createdAt: string;
  costCents: number;
  capCents: number | null;
  paused: boolean;
  items: ChatItem[];
  tasks: { id: string; request: string; status: string; costCents: number; startedAt: string; finishedAt: string | null; agents: string[]; error: string | null }[];
  feedback: { rating: string; note: string | null; message: string | null; createdAt: string }[];
};

/** One chat, all of it, but only when it belongs to this workspace. */
export async function getAdminChat(ctx: AdminContext, workspaceId: string, chatId: string): Promise<AdminChat | null> {
  if (!isId(workspaceId) || !isId(chatId)) return null;
  const { data: chat } = await ctx.db
    .from("conversations")
    .select("id, title, created_by, created_at, cost_cents, cap_cents, paused")
    .eq("id", chatId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (!chat) return null;
  const [{ data: items }, { data: tasks }, { data: feedback }, creator] = await Promise.all([
    ctx.db.from("conversation_items").select("data, position").eq("conversation_id", chatId).eq("workspace_id", workspaceId).order("position", { ascending: true }).limit(5000),
    ctx.db
      .from("tasks")
      .select("id, request, status, cost_cents, started_at, finished_at, agents, error")
      .eq("conversation_id", chatId)
      .eq("workspace_id", workspaceId)
      .order("started_at", { ascending: true })
      .limit(500),
    ctx.db.from("message_feedback").select("rating, note, message, created_at").eq("conversation_id", chatId).eq("workspace_id", workspaceId).order("created_at", { ascending: true }).limit(200),
    chat.created_by ? ctx.db.from("profiles").select("email").eq("id", chat.created_by).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  return {
    id: chat.id,
    title: chat.title || "Untitled chat",
    createdBy: creator.data?.email ?? null,
    createdAt: chat.created_at,
    costCents: chat.cost_cents ?? 0,
    capCents: chat.cap_cents,
    paused: Boolean(chat.paused),
    items: (items ?? []).map((r) => r.data as unknown as ChatItem),
    tasks: (tasks ?? []).map((t) => ({
      id: t.id,
      request: t.request,
      status: t.status,
      costCents: t.cost_cents ?? 0,
      startedAt: t.started_at,
      finishedAt: t.finished_at ?? null,
      agents: t.agents ?? [],
      error: t.error ?? null,
    })),
    feedback: (feedback ?? []).map((f) => ({ rating: f.rating, note: f.note, message: f.message, createdAt: f.created_at })),
  };
}

/** Connections, without their keys or settings. */
export async function adminConnections(ctx: AdminContext, workspaceId: string) {
  if (!isId(workspaceId)) return [];
  const { data } = await ctx.db
    .from("integrations")
    .select("id, provider, label, account_email, status, connected_by, created_at, is_default, scopes")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });
  const rows = data ?? [];
  const people = [...new Set(rows.map((r) => r.connected_by).filter((id): id is string => Boolean(id)))];
  const { data: profiles } = people.length ? await ctx.db.from("profiles").select("id, email").in("id", people) : { data: [] };
  const email = new Map((profiles ?? []).map((p) => [p.id, p.email]));
  return rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    label: r.label,
    accountEmail: r.account_email,
    status: r.status,
    connectedBy: r.connected_by ? (email.get(r.connected_by) ?? null) : null,
    createdAt: r.created_at,
    isDefault: Boolean(r.is_default),
    scopes: r.scopes ?? [],
  }));
}

export async function adminWebsites(ctx: AdminContext, workspaceId: string) {
  if (!isId(workspaceId)) return [];
  const [{ data: sites }, { data: forms }] = await Promise.all([
    ctx.db
      .from("sites")
      .select("id, name, slug, status, current_version, production_url, production_version, custom_domain, published_at, created_at, conversation_id")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
      .limit(200),
    ctx.db.from("site_form_submissions").select("site_id").eq("workspace_id", workspaceId).limit(50_000),
  ]);
  return (sites ?? []).map((s) => ({ ...s, submissions: (forms ?? []).filter((f) => f.site_id === s.id).length }));
}

export async function adminAutomations(ctx: AdminContext, workspaceId: string) {
  if (!isId(workspaceId)) return { workflows: [], agents: [] };
  const [{ data: workflows }, { data: agents }] = await Promise.all([
    ctx.db
      .from("workflows")
      .select("id, name, enabled, frequency, time_of_day, day_of_week, instruction, cap_usd, created_at, steps")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
      .limit(200),
    ctx.db
      .from("custom_agents")
      .select("id, name, description, instructions, model, provider, enabled, runs, last_run_at, web_access, max_cost_usd, created_at")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
      .limit(200),
  ]);
  return { workflows: workflows ?? [], agents: agents ?? [] };
}

export async function adminKnowledge(ctx: AdminContext, workspaceId: string) {
  if (!isId(workspaceId)) return { documents: [], memory: [] };
  const [{ data: documents }, { data: memory }] = await Promise.all([
    ctx.db.from("knowledge_documents").select("id, title, file_name, char_count, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(500),
    ctx.db.from("memory_entries").select("id, category, content, source, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(500),
  ]);
  return { documents: documents ?? [], memory: memory ?? [] };
}

export async function adminFiles(ctx: AdminContext, workspaceId: string) {
  if (!isId(workspaceId)) return [];
  const { data } = await ctx.db
    .from("files")
    .select("id, claude_file_id, name, kind, size_bytes, created_at, conversation_id")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(500);
  return data ?? [];
}

export async function adminActivity(ctx: AdminContext, workspaceId: string) {
  if (!isId(workspaceId)) return { tasks: [], approvals: [], audit: [] };
  const [{ data: tasks }, { data: approvals }, { data: auditRows }] = await Promise.all([
    ctx.db
      .from("tasks")
      .select("id, request, status, cost_cents, started_at, finished_at, agents, error, conversation_id, workflow_id")
      .eq("workspace_id", workspaceId)
      .order("started_at", { ascending: false })
      .limit(200),
    ctx.db.from("tool_approvals").select("id, tool_name, status, created_at, decided_at, conversation_id").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(100),
    ctx.db.from("audit_logs").select("id, action, actor_email, target_type, created_at, details").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(200),
  ]);
  return { tasks: tasks ?? [], approvals: approvals ?? [], audit: auditRows ?? [] };
}

/**
 * Notes that the admin looked (Admin → Audit log). Kept out of the workspace's own audit log, which
 * its owners can read: the workspace is named in the details.
 */
export function recordAdminView(ctx: AdminContext, action: "admin.workspace_viewed" | "admin.chat_viewed" | "admin.file_downloaded", workspaceId: string, target?: { type: string; id: string }) {
  return audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    action,
    targetType: target?.type ?? "workspace",
    targetId: target?.id ?? workspaceId,
    details: { workspaceId },
  });
}
