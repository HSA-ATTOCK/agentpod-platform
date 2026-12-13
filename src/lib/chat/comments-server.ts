import "server-only";
import type { AppContext } from "@/lib/data/context";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { checkComment, commentsNote, excerptOf, type MessageComment } from "./comments";

const PER_CHAT_MAX = 300;

async function names(ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const { data } = await getSupabaseAdmin().from("profiles").select("id, full_name, email").in("id", ids);
  return new Map((data ?? []).map((p) => [p.id, p.full_name || p.email]));
}

/** A chat's comments, oldest first. The conversation must already be checked to be in ctx's workspace. */
export async function listComments(ctx: AppContext, conversationId: string): Promise<{ ready: boolean; comments: MessageComment[] }> {
  if (!isAdminConfigured()) return { ready: false, comments: [] };
  const { data, error } = await getSupabaseAdmin()
    .from("message_comments")
    .select("id, item_id, body, user_id, created_at, sent_at")
    .eq("conversation_id", conversationId)
    .eq("workspace_id", ctx.workspace.id)
    .order("created_at", { ascending: true })
    .limit(PER_CHAT_MAX);
  if (error) {
    if (isMissingTable(error)) warnMissingUpdateOnce("Comments on messages", "message_comments");
    else console.error("[comments] list", error.message);
    return { ready: !isMissingTable(error), comments: [] };
  }
  const who = await names([...new Set(data.map((c) => c.user_id).filter((id): id is string => Boolean(id)))]);
  return {
    ready: true,
    comments: data.map((c) => ({
      id: c.id,
      itemId: c.item_id,
      body: c.body,
      author: c.user_id ? (who.get(c.user_id) ?? null) : null,
      mine: c.user_id === ctx.user.id,
      createdAt: c.created_at,
      sentAt: c.sent_at,
    })),
  };
}

/** What a chat item says, for the comment's quote (read from the saved chat, not from the browser). */
async function itemExcerpt(conversationId: string, itemId: string) {
  const { data } = await getSupabaseAdmin()
    .from("conversation_items")
    .select("type, data")
    .eq("conversation_id", conversationId)
    .eq("client_id", itemId)
    .maybeSingle();
  if (!data) return null;
  const item = data.data as { text?: unknown; name?: unknown; title?: unknown } | null;
  const text = [item?.text, item?.name, item?.title].find((v): v is string => typeof v === "string" && v.trim().length > 0);
  return excerptOf(text ?? data.type);
}

export async function addComment(ctx: AppContext, conversationId: string, itemId: unknown, body: unknown) {
  if (ctx.workspace.role === "viewer") return { error: "Viewers can't comment.", status: 403 };
  const checked = checkComment(body);
  if (!checked.ok) return { error: checked.error, status: 400 };
  if (typeof itemId !== "string" || !itemId || itemId.length > 200) return { error: "That message no longer exists.", status: 404 };
  if (!isAdminConfigured()) return { error: "This needs Baba's server key (SUPABASE_SECRET_KEY).", status: 503 };
  const excerpt = await itemExcerpt(conversationId, itemId);
  if (excerpt === null) return { error: "That message isn't saved yet. Try again in a moment.", status: 404 };
  const { data, error } = await getSupabaseAdmin()
    .from("message_comments")
    .insert({ workspace_id: ctx.workspace.id, conversation_id: conversationId, item_id: itemId, excerpt: excerpt.slice(0, 200), body: checked.body, user_id: ctx.user.id })
    .select("id")
    .single();
  if (error) {
    if (isMissingTable(error)) return { error: "Run the database update 20270118090000_workspace_controls.sql first (Admin → System health).", status: 503 };
    console.error("[comments] add", error.message);
    return { error: "Couldn't save the comment. Please try again.", status: 500 };
  }
  return { id: data.id };
}

/** The person who wrote it, or an owner or admin, can remove a comment. */
export async function removeComment(ctx: AppContext, id: string) {
  if (!isAdminConfigured()) return { error: "This needs Baba's server key (SUPABASE_SECRET_KEY).", status: 503 };
  const admin = getSupabaseAdmin();
  const { data: row } = await admin.from("message_comments").select("id, user_id").eq("id", id).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!row) return { error: "That comment no longer exists.", status: 404 };
  const manager = ctx.workspace.role === "owner" || ctx.workspace.role === "admin";
  if (row.user_id !== ctx.user.id && !manager) return { error: "Only the person who wrote it, or an owner or admin, can remove it.", status: 403 };
  await admin.from("message_comments").delete().eq("id", id);
  return { ok: true };
}

/**
 * The note for the chat's comments not sent to Baba yet, marking them sent. Called as a message goes
 * to Baba; never fails the message (no note when the table is missing or anything goes wrong).
 */
export async function takeUnsentComments(conversationId: string) {
  if (!isAdminConfigured()) return "";
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("message_comments")
    .select("id, excerpt, body, user_id")
    .eq("conversation_id", conversationId)
    .is("sent_at", null)
    .order("created_at", { ascending: true })
    .limit(50);
  if (error || !data?.length) return "";
  const who = await names([...new Set(data.map((c) => c.user_id).filter((id): id is string => Boolean(id)))]);
  await admin.from("message_comments").update({ sent_at: new Date().toISOString() }).in("id", data.map((c) => c.id));
  return commentsNote(data.map((c) => ({ excerpt: c.excerpt, body: c.body, author: c.user_id ? (who.get(c.user_id) ?? null) : null })));
}
