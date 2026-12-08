import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type { Conversation } from "@/types/chat";

export type LiveStatus = NonNullable<Conversation["liveStatus"]>;

/** Tasks older than this aren't "still running" any more (the same window the server follows them for). */
const LIVE_WITHIN_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Which of these conversations have a task Baba is still working on (or waiting for your OK on),
 * from each conversation's latest task. So the chat list shows it straight away, without
 * opening the chat first. Works with the browser's or the server's Supabase client.
 */
export async function liveStatuses(supabase: SupabaseClient<Database>, workspaceId: string, conversationIds: string[]): Promise<Map<string, LiveStatus>> {
  const result = new Map<string, LiveStatus>();
  if (conversationIds.length === 0) return result;
  const { data, error } = await supabase
    .from("tasks")
    .select("conversation_id, status, started_at")
    .eq("workspace_id", workspaceId)
    .in("conversation_id", conversationIds)
    .gte("started_at", new Date(Date.now() - LIVE_WITHIN_MS).toISOString())
    .order("started_at", { ascending: false })
    .limit(500);
  if (error || !data) return result; // just no spinners; the list itself still loads
  const seen = new Set<string>();
  for (const task of data) {
    if (!task.conversation_id || seen.has(task.conversation_id)) continue;
    seen.add(task.conversation_id); // only the latest task counts
    if (task.status === "running" || task.status === "needs_approval") result.set(task.conversation_id, task.status);
  }
  return result;
}
