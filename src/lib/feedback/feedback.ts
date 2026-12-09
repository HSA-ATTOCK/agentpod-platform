import "server-only";
import { routes } from "@/config/routes";
import type { AppContext } from "@/lib/data/context";
import { notifyInApp } from "@/lib/platform/account";
import type { AdminContext } from "@/lib/platform/admin";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { ChatItem } from "@/types/chat";
import type { Database } from "@/types/database";
import { getClaude } from "@/lib/baba/server";
import { audit } from "@/lib/platform/account";
import { cleanNote, feedbackContext, NOTE_MAX, type Rating } from "./context";
import { cleanLesson, LESSON_SYSTEM, lessonRequest, lessonsForPrompt, parseLesson, type LessonScope, type LessonSuggestion } from "./lesson";

export type FeedbackRow = Database["public"]["Tables"]["message_feedback"]["Row"];
export type MyFeedback = Record<string, { rating: Rating; note: string; lesson?: string }>;

/** The table isn't there yet (its SQL file hasn't been run). */
const isMissing = (error: { code?: string } | null) => error?.code === "42P01" || error?.code === "PGRST205";
/** A column isn't there yet (20261227090000_feedback_lessons.sql hasn't been run). */
const isMissingColumn = (error: { code?: string } | null) => error?.code === "42703" || error?.code === "PGRST204";
const LESSONS_SQL = "supabase/migrations/20261227090000_feedback_lessons.sql";

const MISSING_MESSAGE = "Feedback can't be saved yet: the Baba team still needs to finish setting it up.";

/** This person's likes and dislikes in one chat, by message id (to show the thumbs after a reload). */
export async function myFeedback(ctx: AppContext, conversationId: string): Promise<MyFeedback> {
  const read = (columns: string) =>
    ctx.supabase.from("message_feedback").select(columns).eq("conversation_id", conversationId).eq("user_id", ctx.user.id);
  let { data, error } = await read("item_id, rating, note, lesson");
  // Before the lessons SQL file is run there's no lesson column: still show the thumbs
  if (isMissingColumn(error)) ({ data, error } = await read("item_id, rating, note"));
  if (error) {
    if (!isMissing(error)) console.error("[feedback]", error.message);
    return {};
  }
  const rows = (data ?? []) as unknown as { item_id: string; rating: Rating; note: string; lesson?: string }[];
  return Object.fromEntries(rows.map((row) => [row.item_id, { rating: row.rating, note: row.note, ...(row.lesson ? { lesson: row.lesson } : {}) }]));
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

/* ---------------------------------------------------------------- Baba learns from feedback */

/** A fast, low-cost model is enough to write one sentence. */
export const LESSON_MODEL = "claude-haiku-5-5";

async function feedbackRow(ctx: Pick<AdminContext, "db">, id: string) {
  const { data, error } = await ctx.db.from("message_feedback").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("That feedback is gone.");
  return data;
}

/** Claude reads one like or dislike (with the note, the question and Baba's message) and suggests a lesson. */
export async function suggestLesson(ctx: AdminContext, id: string): Promise<LessonSuggestion> {
  const row = await feedbackRow(ctx, id);
  const response = await getClaude().messages.create({
    model: LESSON_MODEL,
    max_tokens: 400,
    output_config: { effort: "low" },
    system: LESSON_SYSTEM,
    messages: [{ role: "user", content: lessonRequest(row) }],
  });
  const text = response.content.map((block) => (block.type === "text" ? block.text : "")).join("");
  const suggestion = parseLesson(text);
  if (!suggestion) throw new LessonError("Claude didn't come up with a lesson for this one. You can write one yourself.");
  return suggestion;
}

/** A problem worth showing the admin as it is. */
export class LessonError extends Error {}

function lessonDbError(error: { code?: string; message: string }): never {
  if (isMissing(error) || isMissingColumn(error) || error.code === "23514") {
    throw new LessonError(`Lessons need one more database step: run ${LESSONS_SQL} in the Supabase SQL editor.`);
  }
  throw new Error(error.message);
}

/** Removes the lesson made from this feedback (the Memory entry or the Baba-wide lesson). */
async function removeLesson(ctx: Pick<AdminContext, "db">, row: { lesson_scope: LessonScope | null; lesson_ref: string | null }) {
  if (!row.lesson_ref) return;
  if (row.lesson_scope === "everyone") await ctx.db.from("baba_lessons").delete().eq("id", row.lesson_ref);
  // Only an entry that still came from feedback (the workspace may have edited it into its own)
  else await ctx.db.from("memory_entries").delete().eq("id", row.lesson_ref).eq("source", "feedback");
}

/**
 * Teaches Baba a lesson from a piece of feedback:
 * - workspace: a Memory entry in the person's workspace (marked "learned from feedback"),
 * - everyone: a Baba-wide lesson added to every workspace's new chats.
 * The feedback is marked dealt with; with `notify` the person hears that Baba learned from it.
 */
export async function learnFromFeedback(
  ctx: AdminContext,
  input: { id: string; lesson: unknown; scope: unknown; category?: unknown; notify: boolean },
) {
  const lesson = cleanLesson(input.lesson);
  if (lesson.length < 5) throw new LessonError("Write the lesson first (a short sentence).");
  const scope: LessonScope = input.scope === "everyone" ? "everyone" : "workspace";
  const row = await feedbackRow(ctx, input.id);
  // Teaching again replaces the earlier lesson instead of adding a second one
  await removeLesson(ctx, row);

  let ref: string;
  if (scope === "everyone") {
    const { data, error } = await ctx.db
      .from("baba_lessons")
      .insert({ content: lesson, enabled: true, feedback_id: row.id, created_by: ctx.user.id })
      .select("id")
      .single();
    if (error) lessonDbError(error);
    ref = data.id;
  } else {
    const category = typeof input.category === "string" && /^[a-z]{2,20}$/.test(input.category) ? input.category : "style";
    const { data, error } = await ctx.db
      .from("memory_entries")
      .insert({ workspace_id: row.workspace_id, category, content: lesson, source: "feedback", created_by: ctx.user.id })
      .select("id")
      .single();
    if (error) lessonDbError(error);
    ref = data.id;
  }

  const now = new Date().toISOString();
  const { error } = await ctx.db
    .from("message_feedback")
    .update({
      status: "resolved",
      lesson,
      lesson_scope: scope,
      lesson_ref: ref,
      admin_note: `Baba learned: ${lesson}`,
      resolved_by: ctx.user.id,
      resolved_at: now,
      ...(input.notify ? { notified_at: now } : {}),
    })
    .eq("id", row.id);
  if (error) lessonDbError(error);

  if (input.notify) {
    await notifyInApp([
      {
        userId: row.user_id,
        workspaceId: row.workspace_id,
        kind: "success",
        title: "Baba learned from your feedback",
        body: lesson,
        link: `${routes.ask}?c=${row.conversation_id}&m=${encodeURIComponent(row.item_id)}&ws=${row.workspace_id}`,
      },
    ]);
  }
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: row.workspace_id,
    action: "feedback.lesson_learned",
    targetType: "message_feedback",
    targetId: row.id,
    details: { scope, lesson },
  });
  return { lesson, scope };
}

/** Takes back the lesson learned from this feedback (the feedback itself stays dealt with). */
export async function unlearnFeedback(ctx: AdminContext, id: string) {
  const row = await feedbackRow(ctx, id);
  await removeLesson(ctx, row);
  const { error } = await ctx.db.from("message_feedback").update({ lesson: "", lesson_scope: null, lesson_ref: null }).eq("id", id);
  if (error) lessonDbError(error);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, workspaceId: row.workspace_id, action: "feedback.lesson_removed", targetType: "message_feedback", targetId: id });
}

export type AdminLesson = {
  id: string;
  scope: LessonScope;
  content: string;
  enabled: boolean;
  workspaceName: string | null;
  createdAt: string;
};

/** Every lesson learned from feedback: the Baba-wide ones and each workspace's. */
export async function listLessons(ctx: AdminContext): Promise<{ lessons: AdminLesson[]; missing: boolean }> {
  const [everyone, memory] = await Promise.all([
    ctx.db.from("baba_lessons").select("id, content, enabled, created_at").order("created_at", { ascending: false }).limit(200),
    ctx.db.from("memory_entries").select("id, content, workspace_id, created_at").eq("source", "feedback").order("created_at", { ascending: false }).limit(200),
  ]);
  if (everyone.error) return { lessons: [], missing: isMissing(everyone.error) };
  const wsIds = [...new Set((memory.data ?? []).map((m) => m.workspace_id))];
  const { data: workspaces } = wsIds.length ? await ctx.db.from("workspaces").select("id, name").in("id", wsIds) : { data: [] };
  const names = new Map((workspaces ?? []).map((w) => [w.id, w.name]));
  return {
    missing: false,
    lessons: [
      ...(everyone.data ?? []).map((l) => ({ id: l.id, scope: "everyone" as const, content: l.content, enabled: l.enabled, workspaceName: null, createdAt: l.created_at })),
      ...(memory.data ?? []).map((m) => ({ id: m.id, scope: "workspace" as const, content: m.content, enabled: true, workspaceName: names.get(m.workspace_id) ?? null, createdAt: m.created_at })),
    ],
  };
}

/** Turns a Baba-wide lesson off or on (off: new chats stop getting it, but it's kept). */
export async function setLessonEnabled(ctx: AdminContext, id: string, enabled: boolean) {
  const { error } = await ctx.db.from("baba_lessons").update({ enabled, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) lessonDbError(error);
}

/** Deletes a lesson, and clears it from the feedback it came from. */
export async function deleteLesson(ctx: AdminContext, id: string, scope: LessonScope) {
  const { error } =
    scope === "everyone"
      ? await ctx.db.from("baba_lessons").delete().eq("id", id)
      : await ctx.db.from("memory_entries").delete().eq("id", id).eq("source", "feedback");
  if (error) lessonDbError(error);
  await ctx.db.from("message_feedback").update({ lesson: "", lesson_scope: null, lesson_ref: null }).eq("lesson_ref", id);
  await audit({ actorId: ctx.user.id, actorEmail: ctx.user.email, action: "feedback.lesson_removed", targetType: scope === "everyone" ? "baba_lesson" : "memory_entry", targetId: id });
}

/** Baba-wide lessons for the first message of a new chat ("" when there are none, or before the SQL is run). */
export async function babaLessonsForPrompt(): Promise<string> {
  if (!isAdminConfigured()) return "";
  const { data, error } = await getSupabaseAdmin()
    .from("baba_lessons")
    .select("content")
    .eq("enabled", true)
    .order("created_at", { ascending: true })
    .limit(50);
  if (error) {
    if (!isMissing(error)) console.error("[feedback] lessons", error.message);
    return "";
  }
  return lessonsForPrompt((data ?? []).map((l) => l.content));
}
