import "server-only";
import { routes } from "@/config/routes";
import type { AppContext } from "@/lib/data/context";
import { notifyInApp } from "@/lib/platform/account";
import type { AdminContext } from "@/lib/platform/admin";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { ChatItem } from "@/types/chat";
import type { Database } from "@/types/database";
import { cleanNote, feedbackContext, NOTE_MAX, type Rating } from "./context";

export type FeedbackRow = Database["public"]["Tables"]["message_feedback"]["Row"];
export type MyFeedback = Record<string, { rating: Rating; note: string }>;

/** The table isn't there yet (its SQL file hasn't been run). */
const isMissing = (error: { code?: string } | null) => error?.code === "42P01" || error?.code === "PGRST205";

const MISSING_MESSAGE = "Feedback can't be saved yet: the Baba team still needs to finish setting it up.";

/** This person's likes and dislikes in one chat, by message id (to show the thumbs after a reload). */
export async function myFeedback(ctx: AppContext, conversationId: string): Promise<MyFeedback> {
  const { data, error } = await ctx.supabase
    .from("message_feedback")
    .select("item_id, rating, note")
    .eq("conversation_id", conversationId)
    .eq("user_id", ctx.user.id);
  if (error) {
    if (!isMissing(error)) console.error("[feedback]", error.message);
    return {};
  }
  return Object.fromEntries((data ?? []).map((row) => [row.item_id, { rating: row.rating, note: row.note }]));
}

export type SaveFeedback = {
  conversationId: string;
  itemId: string;
  /** null takes the like or dislike away. */
  rating: Rating | null;
  note?: string;
  /** What the browser shows, used only when the message hasn't reached the database yet. */
  fallback?: { message?: unknown; request?: unknown };
};

/**
 * Saves a like or dislike (and its note) on one of Baba's messages.
 * The chat must be in the person's current workspace (checked through Row Level Security), and
 * a copy of the message and of what they asked is kept for Admin → Feedback.
 * Any change opens it again for the platform admin.
 */
export async function saveFeedback(ctx: AppContext, input: SaveFeedback): Promise<{ rating: Rating | null; note: string }> {
  if (!isAdminConfigured()) throw new Error("Feedback isn't available on this server yet (SUPABASE_SECRET_KEY is missing).");
  const { data: conversation } = await ctx.supabase
    .from("conversations")
    .select("id, workspace_id")
    .eq("id", input.conversationId)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
  if (!conversation) throw new Error("This chat isn't in your workspace.");

  const db = getSupabaseAdmin();
  const where = { user_id: ctx.user.id, conversation_id: conversation.id, item_id: input.itemId };

  if (input.rating === null) {
    const { error } = await db.from("message_feedback").delete().match(where);
    if (error) throw new Error(isMissing(error) ? MISSING_MESSAGE : "Couldn't save that. Please try again.");
    return { rating: null, note: "" };
  }

  // The message and the question come from the saved chat; the browser's copy only fills in for
  // a message that was just written and isn't saved yet
  const { data: rows } = await ctx.supabase
    .from("conversation_items")
    .select("data")
    .eq("conversation_id", conversation.id)
    .order("position", { ascending: true });
  const items = ((rows ?? []) as { data: unknown }[]).map((r) => r.data as ChatItem);
  const found = feedbackContext(items, input.itemId);
  if (!found && items.some((i) => i.id === input.itemId)) throw new Error("This message can't be rated.");
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const about = found ?? { message: text(input.fallback?.message, 4000), request: text(input.fallback?.request, NOTE_MAX) };

  const note = cleanNote(input.note);
  const { error } = await db.from("message_feedback").upsert(
    {
      ...where,
      workspace_id: conversation.workspace_id,
      rating: input.rating,
      note,
      message: about.message,
      request: about.request,
      status: "open",
      resolved_at: null,
      resolved_by: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,conversation_id,item_id" },
  );
  if (error) throw new Error(isMissing(error) ? MISSING_MESSAGE : "Couldn't save that. Please try again.");
  return { rating: input.rating, note };
}

/* ---------------------------------------------------------------- Admin → Feedback */

export type FeedbackFilter = "dislikes" | "likes" | "resolved" | "all";

export type AdminFeedback = FeedbackRow & {
  workspaceName: string | null;
  personName: string | null;
  personEmail: string | null;
  chatTitle: string | null;
};

/** Feedback for Admin → Feedback, newest first, with who gave it and where. */
export async function listFeedback(ctx: AdminContext, filter: FeedbackFilter) {
  let query = ctx.db.from("message_feedback").select("*").order("updated_at", { ascending: false }).limit(200);
  if (filter === "dislikes") query = query.eq("status", "open").eq("rating", "down");
  if (filter === "likes") query = query.eq("status", "open").eq("rating", "up");
  if (filter === "resolved") query = query.eq("status", "resolved");
  const [{ data, error }, counts] = await Promise.all([query, feedbackCounts(ctx)]);
  if (error) return { rows: [] as AdminFeedback[], counts, missing: isMissing(error) };
  const list = data ?? [];
  const ids = (key: "workspace_id" | "user_id" | "conversation_id") => [...new Set(list.map((r) => r[key]))];
  const [workspaces, people, chats] = await Promise.all([
    list.length ? ctx.db.from("workspaces").select("id, name").in("id", ids("workspace_id")) : { data: [] },
    list.length ? ctx.db.from("profiles").select("id, email, full_name").in("id", ids("user_id")) : { data: [] },
    list.length ? ctx.db.from("conversations").select("id, title").in("id", ids("conversation_id")) : { data: [] },
  ]);
  const byId = <T extends { id: string }>(rows: T[] | null) => new Map((rows ?? []).map((r) => [r.id, r]));
  const ws = byId(workspaces.data as { id: string; name: string }[] | null);
  const ppl = byId(people.data as { id: string; email: string | null; full_name: string | null }[] | null);
  const ch = byId(chats.data as { id: string; title: string }[] | null);
  const rows: AdminFeedback[] = list.map((r) => ({
    ...r,
    workspaceName: ws.get(r.workspace_id)?.name ?? null,
    personName: ppl.get(r.user_id)?.full_name ?? null,
    personEmail: ppl.get(r.user_id)?.email ?? null,
    chatTitle: ch.get(r.conversation_id)?.title ?? null,
  }));
  return { rows, counts, missing: false };
}

/** How many open dislikes and likes there are (for the tabs and the menu badge). */
export async function feedbackCounts(ctx: Pick<AdminContext, "db">) {
  const count = (rating: Rating) =>
    ctx.db.from("message_feedback").select("id", { count: "exact", head: true }).eq("status", "open").eq("rating", rating);
  const [down, up] = await Promise.all([count("down"), count("up")]);
  return { dislikes: down.count ?? 0, likes: up.count ?? 0 };
}

/**
 * Marks feedback as dealt with, with a note on what was done. With `notify`, the person gets a
 * notification (bell menu and phone) that links back to the message they rated.
 */
export async function resolveFeedback(ctx: AdminContext, id: string, adminNote: string, notify: boolean) {
  const note = adminNote.trim().slice(0, NOTE_MAX);
  const { data: row, error } = await ctx.db
    .from("message_feedback")
    .update({ status: "resolved", admin_note: note, resolved_by: ctx.user.id, resolved_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) throw new Error("That feedback is gone.");
  if (notify) {
    const disliked = row.rating === "down";
    await notifyInApp([
      {
        userId: row.user_id,
        workspaceId: row.workspace_id,
        kind: disliked ? "success" : "info",
        title: disliked ? "We looked at what you didn't like" : "Thanks for your feedback",
        body: note || (disliked ? "Thanks for telling us. We've looked into it." : "Glad Baba helped."),
        link: `${routes.ask}?c=${row.conversation_id}&m=${encodeURIComponent(row.item_id)}&ws=${row.workspace_id}`,
      },
    ]);
    await ctx.db.from("message_feedback").update({ notified_at: new Date().toISOString() }).eq("id", id);
  }
}

export async function reopenFeedback(ctx: AdminContext, id: string) {
  const { error } = await ctx.db.from("message_feedback").update({ status: "open", resolved_at: null, resolved_by: null }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function deleteFeedback(ctx: AdminContext, id: string) {
  const { error } = await ctx.db.from("message_feedback").delete().eq("id", id);
  if (error) throw new Error(error.message);
}
