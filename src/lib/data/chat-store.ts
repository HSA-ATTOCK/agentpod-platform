"use client";

import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { Json } from "@/types/database";
import type { ChatItem, Conversation } from "@/types/chat";
import { liveStatuses } from "./live-status";

/**
 * Saving and loading Ask Baba conversations from the browser.
 * Runs as the signed-in user; Row Level Security keeps each workspace's chats private.
 */

export async function createConversation(input: { id: string; workspaceId: string; userId: string; title: string }) {
  const { error } = await getSupabaseBrowser().from("conversations").insert({
    id: input.id,
    workspace_id: input.workspaceId,
    created_by: input.userId,
    title: input.title,
  });
  if (error) throw new Error("Couldn't start a new conversation. Please try again.");
}

export async function loadConversationItems(conversationId: string): Promise<ChatItem[]> {
  const { data, error } = await getSupabaseBrowser()
    .from("conversation_items")
    .select("data, by_support")
    .eq("conversation_id", conversationId)
    .order("position", { ascending: true });
  if (error) throw new Error("Couldn't load this conversation.");
  return data.map((row) => withSupportMark(row.data as unknown as ChatItem, row.by_support));
}

/**
 * "Baba support" on a message comes only from the database's by_support column, which the database
 * sets itself (migration 20270115090000_support_access.sql): whatever the saved data says is ignored.
 */
function withSupportMark(item: ChatItem, bySupport: boolean | null | undefined): ChatItem {
  if (item.type !== "user") return item;
  const { bySupport: _ignored, ...rest } = item;
  void _ignored;
  return bySupport === true ? { ...rest, bySupport: true } : rest;
}

/** The mark is never saved inside the message itself. */
function withoutSupportMark(item: ChatItem): ChatItem {
  if (item.type !== "user" || !("bySupport" in item)) return item;
  const { bySupport: _ignored, ...rest } = item;
  void _ignored;
  return rest;
}

/** Inserts new items and updates changed ones (matched by the item's own id). */
export async function saveConversationItems(conversationId: string, workspaceId: string, items: ChatItem[]) {
  if (items.length === 0) return;
  const { error } = await getSupabaseBrowser()
    .from("conversation_items")
    .upsert(
      items.map((item) => ({
        conversation_id: conversationId,
        workspace_id: workspaceId,
        client_id: item.id,
        type: item.type,
        data: withoutSupportMark(item) as unknown as Json,
      })),
      { onConflict: "conversation_id,client_id" },
    );
  if (error) throw new Error(error.message);
}

export async function renameConversation(conversationId: string, title: string) {
  // Database rules let only its starter, owners and admins change it: no row back means it wasn't allowed
  const { data, error } = await getSupabaseBrowser().from("conversations").update({ title }).eq("id", conversationId).select("id");
  if (error || !data?.length) throw new Error("Couldn't rename the conversation.");
}

export async function deleteConversation(conversationId: string) {
  const { data, error } = await getSupabaseBrowser().from("conversations").delete().eq("id", conversationId).select("id");
  if (error || !data?.length) throw new Error("Couldn't delete the conversation.");
}

const CONVERSATION_COLUMNS = "id, title, updated_at, claude_session_id, cost_cents, cap_cents, paused, created_by";

/** The workspace's most recent conversations (same as the server's first load). */
export async function listRecentConversations(workspaceId: string, limit = 50): Promise<Conversation[]> {
  const { data, error } = await getSupabaseBrowser()
    .from("conversations")
    .select(CONVERSATION_COLUMNS)
    .eq("workspace_id", workspaceId)
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  const live = await liveStatuses(getSupabaseBrowser(), workspaceId, data.map((row) => row.id));
  return data.map((row) => ({ ...toConversation(row), liveStatus: live.get(row.id) }));
}

/** One conversation (without its messages), e.g. an older one a search result points to. Null when it's gone. */
export async function loadConversation(id: string): Promise<Conversation | null> {
  const { data, error } = await getSupabaseBrowser().from("conversations").select(CONVERSATION_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toConversation(data) : null;
}

function toConversation(row: {
  id: string;
  title: string;
  updated_at: string;
  claude_session_id: string | null;
  cost_cents: number;
  cap_cents: number | null;
  paused: boolean;
  created_by: string | null;
}): Conversation {
  return {
    id: row.id,
    title: row.title,
    updatedAt: row.updated_at,
    sessionId: row.claude_session_id ?? undefined,
    cost: row.claude_session_id ? { cents: row.cost_cents, capCents: row.cap_cents } : undefined,
    paused: row.paused,
    createdBy: row.created_by ?? undefined,
    tools: [],
    items: [],
    loaded: false,
  };
}
