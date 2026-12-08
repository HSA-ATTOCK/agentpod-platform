import "server-only";
import type { AppContext } from "@/lib/data/context";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { parseChatModel, type ChatModelChoice, type ModelPicks } from "./chat-models";

export type { ModelPicks };

/**
 * Models picked in Ask Baba, kept on the server so they follow the person to their other devices
 * (supabase/migrations/20261210090000_chat_model_picks.sql):
 * - a model picked for a chat that has started, used from its next message (then removed);
 * - the model a person picked for their new chats.
 * A choice of null means Baba's usual setting. Before the SQL file is run, `available` is false and
 * the browser keeps picks itself, as before.
 */

type PickRow = { model: string | null; effort: string | null };

/** A stored pick: null for Baba's usual setting (or a model that's no longer offered). */
function choiceOf(row: PickRow): ChatModelChoice | null {
  return row.model ? parseChatModel({ model: row.model, effort: row.effort }) : null;
}

function isMissingTable(error: { code?: string; message?: string } | null) {
  return Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message ?? "")));
}

/** The person's picks in the open workspace (read as them, through Row Level Security). Never throws. */
export async function readModelPicks(ctx: AppContext, conversationId?: string): Promise<ModelPicks> {
  let chatsQuery = ctx.supabase.from("chat_model_picks").select("conversation_id, model, effort").eq("workspace_id", ctx.workspace.id).limit(500);
  if (conversationId) chatsQuery = chatsQuery.eq("conversation_id", conversationId);
  const [chats, mine] = await Promise.all([chatsQuery, ctx.supabase.from("user_chat_settings").select("model, effort").eq("user_id", ctx.user.id).maybeSingle()]);
  if (isMissingTable(chats.error) || isMissingTable(mine.error)) return { available: false, chats: {} };
  if (chats.error || mine.error) {
    console.error("[model-picks] read", chats.error?.message ?? mine.error?.message);
    return { available: false, chats: {} };
  }
  return {
    available: true,
    newChats: mine.data ? choiceOf(mine.data) : undefined,
    chats: Object.fromEntries((chats.data ?? []).map((row) => [row.conversation_id, choiceOf(row)])),
  };
}

export type SavePickResult = { ok: true } | { ok: false; status: number; error: string };

const unavailable: SavePickResult = { ok: false, status: 501, error: "Model picks can't be saved on the server yet (run supabase/migrations/20261210090000_chat_model_picks.sql)." };

/**
 * Saves (or, with `pick` undefined, removes) a pick: for a chat when `conversation` is given, otherwise
 * the person's pick for new chats. The caller has checked the person may use the chat.
 */
export async function saveModelPick(
  ctx: AppContext,
  conversation: { id: string; workspace_id: string } | null,
  pick: ChatModelChoice | null | undefined,
): Promise<SavePickResult> {
  if (!isAdminConfigured()) return unavailable;
  const db = getSupabaseAdmin();
  const values = { model: pick?.model ?? null, effort: pick?.effort ?? null, updated_at: new Date().toISOString() };
  const { error } = conversation
    ? pick === undefined
      ? await db.from("chat_model_picks").delete().eq("conversation_id", conversation.id)
      : await db
          .from("chat_model_picks")
          .upsert({ conversation_id: conversation.id, workspace_id: conversation.workspace_id, updated_by: ctx.user.id, ...values }, { onConflict: "conversation_id" })
    : pick === undefined
      ? await db.from("user_chat_settings").delete().eq("user_id", ctx.user.id)
      : await db.from("user_chat_settings").upsert({ user_id: ctx.user.id, ...values }, { onConflict: "user_id" });
  if (isMissingTable(error)) return unavailable;
  if (error) {
    console.error("[model-picks] save", error.message);
    return { ok: false, status: 500, error: "Couldn't save the model you picked. Please try again." };
  }
  return { ok: true };
}

/** A chat's waiting pick has been used by its next message (or isn't wanted): remove it. Never throws. */
export async function clearChatPick(conversationId: string) {
  if (!isAdminConfigured()) return;
  const { error } = await getSupabaseAdmin().from("chat_model_picks").delete().eq("conversation_id", conversationId);
  if (error && !isMissingTable(error)) console.error("[model-picks] clear", error.message);
}
