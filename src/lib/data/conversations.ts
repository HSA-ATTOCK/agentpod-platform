import "server-only";
import type { Conversation } from "@/types/chat";
import type { AppContext } from "./context";
import { liveStatuses } from "./live-status";

const COLUMNS = "id, title, updated_at, claude_session_id, cost_cents, cap_cents, paused, created_by";

/**
 * The workspace's most recent conversations (messages load when one is opened).
 * include: a conversation a link points to (?c=), added even when it's older than the most recent ones.
 */
export async function listConversations(ctx: AppContext, limit = 50, include?: string): Promise<Conversation[]> {
  const { data: recent, error } = await ctx.supabase
    .from("conversations")
    .select(COLUMNS)
    .eq("workspace_id", ctx.workspace.id)
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Couldn't load conversations: ${error.message}`);
  const data = [...recent];
  if (include && /^[0-9a-f-]{36}$/i.test(include) && !data.some((c) => c.id === include)) {
    const { data: linked } = await ctx.supabase.from("conversations").select(COLUMNS).eq("workspace_id", ctx.workspace.id).eq("id", include).maybeSingle();
    if (linked) data.push(linked);
  }

  const live = await liveStatuses(ctx.supabase, ctx.workspace.id, data.map((row) => row.id));
  return data.map((row) => ({
    id: row.id,
    title: row.title,
    updatedAt: row.updated_at,
    sessionId: row.claude_session_id ?? undefined,
    cost: row.claude_session_id ? { cents: row.cost_cents, capCents: row.cap_cents } : undefined,
    paused: row.paused,
    createdBy: row.created_by ?? undefined,
    liveStatus: live.get(row.id),
    tools: [],
    items: [],
    loaded: false,
  }));
}
