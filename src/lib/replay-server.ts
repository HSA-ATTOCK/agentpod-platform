import "server-only";
import { cache } from "react";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { ChatItem } from "@/types/chat";
import { replayItems, SHARE_TOKEN, type ReplayItem } from "./replay";

export type Replay = { title: string; createdAt: string; items: ReplayItem[] };

/**
 * The replay behind a public link, or null when the link is unknown or was stopped. Read with
 * Baba's server key (visitors aren't signed in), and only what replayItems lets through.
 */
export const loadReplay = cache(async (token: string): Promise<Replay | null> => {
  if (!SHARE_TOKEN.test(token) || !isAdminConfigured()) return null;
  const db = getSupabaseAdmin();
  const { data: share } = await db.from("conversation_shares").select("id, conversation_id, created_at").eq("token", token).is("revoked_at", null).maybeSingle();
  if (!share) return null;
  const [{ data: conversation }, { data: rows }] = await Promise.all([
    db.from("conversations").select("title").eq("id", share.conversation_id).maybeSingle(),
    db.from("conversation_items").select("data").eq("conversation_id", share.conversation_id).order("position", { ascending: true }).limit(2000),
  ]);
  if (!conversation) return null;
  return { title: conversation.title || "A task Baba did", createdAt: share.created_at, items: replayItems((rows ?? []).map((r) => r.data as unknown as ChatItem)) };
});

/** Counts a visit (roughly: two visits at the same moment may count once). */
export async function countReplayView(token: string) {
  if (!SHARE_TOKEN.test(token) || !isAdminConfigured()) return;
  const db = getSupabaseAdmin();
  const { data } = await db.from("conversation_shares").select("id, views").eq("token", token).is("revoked_at", null).maybeSingle();
  if (data) await db.from("conversation_shares").update({ views: (data.views ?? 0) + 1, last_viewed_at: new Date().toISOString() }).eq("id", data.id);
}
