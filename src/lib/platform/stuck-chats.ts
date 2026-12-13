import "server-only";
import { diagnoseChat, type ChatFacts, type Diagnosis, type SessionFacts } from "@/lib/baba/chat-health";
import { getClaude } from "@/lib/baba/server";
import { capLifted } from "@/lib/baba/stream-turn";
import { audit } from "@/lib/platform/account";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

/** What Admin sees for one chat: Baba's record, Claude's session and whether they disagree. */
export type ChatCheck = {
  conversationId: string;
  workspaceId: string;
  workspaceName: string | null;
  title: string;
  updatedAt: string;
  paused: boolean;
  taskStatus: ChatFacts["taskStatus"];
  followed: boolean;
  /** null: the chat has no Claude session; "missing": Claude doesn't know it. */
  session: (SessionFacts & { capCents: number | null; spentCents: number | null; lastEvent?: { type: string; at: string | null } }) | "missing" | null;
  /** Claude couldn't be asked (the check isn't reliable). */
  sessionError?: string;
  diagnosis: Diagnosis;
};

const CONVERSATION_COLUMNS = "id, workspace_id, title, claude_session_id, paused, updated_at, workspaces (name)";
type ConversationRow = {
  id: string;
  workspace_id: string;
  title: string;
  claude_session_id: string | null;
  paused: boolean;
  updated_at: string;
  workspaces: { name: string } | null;
};

type LeaseTable = {
  from(table: "baba_followers"): {
    select(columns: "lease_until"): { eq(column: "conversation_id", value: string): { maybeSingle(): PromiseLike<{ data: { lease_until: string } | null }> } };
  };
};

async function sessionFacts(sessionId: string): Promise<{ session: ChatCheck["session"]; error?: string }> {
  try {
    const session = await getClaude().beta.sessions.retrieve(sessionId);
    const cap = session.budget ? Number(session.budget.max_list_cost.amount) : null;
    const spent = session.usage?.list_cost ? Number(session.usage.list_cost.amount) : null;
    // Claude's latest event (best effort: the status above is what counts)
    let lastEvent: { type: string; at: string | null } | undefined;
    try {
      for await (const event of getClaude().beta.sessions.events.list(sessionId, { order: "desc" })) {
        const at = (event as { processed_at?: string | null }).processed_at ?? null;
        lastEvent = { type: event.type, at };
        break;
      }
    } catch {
      // leave it out
    }
    return { session: { status: session.status, capLifted: capLifted(session), capCents: cap, spentCents: spent, ...(lastEvent && { lastEvent }) } };
  } catch (error) {
    if ((error as { status?: number }).status === 404) return { session: "missing" };
    return { session: null, error: error instanceof Error ? error.message : "Claude didn't answer." };
  }
}

async function checkRow(row: ConversationRow, now: number): Promise<ChatCheck> {
  const admin = getSupabaseAdmin();
  const [task, lease, claude] = await Promise.all([
    admin.from("tasks").select("status").eq("conversation_id", row.id).order("started_at", { ascending: false }).limit(1).maybeSingle(),
    // Not in the generated types (only the server uses it, see 20261209090000_baba_followers.sql)
    (admin as unknown as LeaseTable).from("baba_followers").select("lease_until").eq("conversation_id", row.id).maybeSingle(),
    row.claude_session_id ? sessionFacts(row.claude_session_id) : Promise.resolve({ session: null as ChatCheck["session"], error: undefined }),
  ]);
  const followed = Boolean(lease.data && Date.parse(lease.data.lease_until) > now);
  const taskStatus = task.data?.status ?? null;
  const session = claude.session;
  const diagnosis = claude.error
    ? { stuck: false, summary: `Couldn't ask Claude: ${claude.error}`, fix: null }
    : diagnoseChat({
        paused: row.paused,
        taskStatus,
        idleMs: now - Date.parse(row.updated_at),
        followed,
        session: session && session !== "missing" ? { status: session.status, capLifted: session.capLifted } : session,
      });
  return {
    conversationId: row.id,
    workspaceId: row.workspace_id,
    workspaceName: row.workspaces?.name ?? null,
    title: row.title,
    updatedAt: row.updated_at,
    paused: row.paused,
    taskStatus,
    followed,
    session,
    ...(claude.error && { sessionError: claude.error }),
    diagnosis,
  };
}

/** Checks one chat with Claude (the admin chat view's "Check with Claude"). */
export async function checkChat(conversationId: string): Promise<ChatCheck | null> {
  const { data } = await getSupabaseAdmin().from("conversations").select(CONVERSATION_COLUMNS).eq("id", conversationId).maybeSingle();
  return data ? checkRow(data as unknown as ConversationRow, Date.now()) : null;
}

/** How far back the scan looks, and how many chats it asks Claude about at most. */
const SCAN_DAYS = 30;
const SCAN_LIMIT = 60;

/**
 * Admin → System health → Stuck chats: chats that look active (paused, or a task running or waiting
 * for an OK) in the last 30 days, each checked with Claude. Returns the stuck ones and how many were checked.
 */
export async function listStuckChats(now = Date.now()) {
  const admin = getSupabaseAdmin();
  const since = new Date(now - SCAN_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const [tasks, paused] = await Promise.all([
    admin
      .from("tasks")
      .select("conversation_id")
      .in("status", ["running", "needs_approval", "paused"])
      .not("conversation_id", "is", null)
      .gte("started_at", since)
      .order("started_at", { ascending: false })
      .limit(SCAN_LIMIT),
    admin.from("conversations").select("id").eq("paused", true).gte("updated_at", since).order("updated_at", { ascending: false }).limit(SCAN_LIMIT),
  ]);
  const ids = [...new Set([...(tasks.data ?? []).map((t) => t.conversation_id!), ...(paused.data ?? []).map((c) => c.id)])].slice(0, SCAN_LIMIT);
  if (!ids.length) return { checked: 0, stuck: [] as ChatCheck[] };
  const { data: rows } = await admin.from("conversations").select(CONVERSATION_COLUMNS).in("id", ids);
  const checks: ChatCheck[] = [];
  // A few at a time: each asks Claude once
  const list = (rows ?? []) as unknown as ConversationRow[];
  for (let i = 0; i < list.length; i += 6) checks.push(...(await Promise.all(list.slice(i, i + 6).map((row) => checkRow(row, now)))));
  return { checked: checks.length, stuck: checks.filter((c) => c.diagnosis.stuck).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
}

/**
 * Fixes a stuck chat after checking it again: "follow" catches up from Claude's history and carries on
 * (which sets paused, done or failed the right way); "fail" marks a task whose session has ended as failed.
 */
export async function fixStuckChat(conversationId: string, actor: { id: string; email: string }) {
  const check = await checkChat(conversationId);
  if (!check) return { ok: false as const, error: "That chat no longer exists." };
  if (!check.diagnosis.stuck || !check.diagnosis.fix) return { ok: true as const, check, note: "Nothing to fix: it isn't stuck any more." };
  const admin = getSupabaseAdmin();
  if (check.diagnosis.fix === "fail") {
    const { data: task } = await admin.from("tasks").select("id, status").eq("conversation_id", conversationId).order("started_at", { ascending: false }).limit(1).maybeSingle();
    if (task && ["running", "needs_approval", "paused"].includes(task.status)) {
      await admin
        .from("tasks")
        .update({ status: "failed", error: "Claude's session ended, so this task couldn't continue (closed from Admin).", finished_at: new Date().toISOString() })
        .eq("id", task.id);
    }
    await admin.from("conversations").update({ paused: false }).eq("id", conversationId);
  } else {
    const { data: conversation } = await admin
      .from("conversations")
      .select("id, workspace_id, claude_session_id, cost_cents, cap_cents, paused")
      .eq("id", conversationId)
      .maybeSingle();
    if (!conversation) return { ok: false as const, error: "That chat no longer exists." };
    const { followConversation } = await import("@/lib/baba/follower");
    const follower = await followConversation(conversation);
    if (!follower) return { ok: false as const, error: "Baba couldn't follow this chat (its workspace has no member who can run tasks, or Baba isn't set up)." };
  }
  await audit({
    actorId: actor.id,
    actorEmail: actor.email,
    workspaceId: check.workspaceId,
    action: "admin.stuck_chat_fixed",
    targetType: "conversation",
    targetId: conversationId,
    details: { fix: check.diagnosis.fix, problem: check.diagnosis.summary },
  });
  return { ok: true as const, check, note: check.diagnosis.fix === "fail" ? "Marked as failed." : "Baba is catching up with Claude; refresh in a minute." };
}
