import "server-only";
import type { AppContext } from "@/lib/data/context";
import { audit } from "@/lib/platform/account";
import { isMissingTable } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { UNDO_DAYS, undoListText, undoPlan, type UndoFacts, type UndoRow } from "./undo-plan";

/**
 * Undo for approved actions (server side; the plan is in undo-plan.ts). Before an approved step
 * runs, what it will change is read; after it worked, the reverse step is kept for 7 days in
 * action_undos. Undo runs that reverse step as the person who clicks it: owners and admins, or the
 * member who approved the original step. Viewers can't.
 */

type Input = Record<string, unknown>;
type ToolResult = { text: string; isError: boolean };
/** Runs a tool the way an approved step runs (custom-tools.ts passes its runTool). */
export type UndoRunner = (name: string, input: Input, scope: { workspaceId: string; sessionId: string; conversationId: string; ctx: AppContext }) => Promise<ToolResult>;

export const UNDO_NOT_SET_UP = "Undo needs a database update first: run supabase/migrations/20270119090000_automation_extras.sql in the Supabase SQL editor.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
/** The copy each n8n step keeps just before it changes the workflow (see keepVersion in integrations/n8n.ts). */
const N8N_REASON: Record<string, string> = { n8n_save: "before_change", n8n_delete: "before_delete", n8n_versions: "before_restore" };

export class UndoError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** What a step will change, read just before it runs (never throws: undo is a bonus, not a blocker). */
export async function undoFactsBefore(name: string, input: Input, ctx: AppContext): Promise<UndoFacts> {
  if (!isAdminConfigured()) return {};
  const db = getSupabaseAdmin();
  try {
    if (name === "site_restore_version" || name === "site_publish_production") {
      const siteId = str(input, "site_id");
      if (!UUID.test(siteId)) return {};
      const { data } = await db.from("sites").select("current_version, production_version").eq("id", siteId).eq("workspace_id", ctx.workspace.id).maybeSingle();
      if (!data) return {};
      return name === "site_restore_version" ? { previousVersion: data.current_version } : { previousProductionVersion: data.production_version };
    }
    if (name === "memory_delete") {
      const id = str(input, "id");
      if (!UUID.test(id)) return {};
      const { data } = await db.from("memory_entries").select("category, content").eq("id", id).eq("workspace_id", ctx.workspace.id).maybeSingle();
      return data ? { memory: { category: data.category, content: data.content } } : {};
    }
  } catch (error) {
    console.error("[undo] facts", name, error);
  }
  return {};
}

/** After an n8n step ran: the copy it kept just before changing the workflow (made by this person, since `since`). */
export async function n8nKeptVersion(name: string, input: Input, ctx: AppContext, since: string): Promise<string | null> {
  const reason = N8N_REASON[name];
  const workflowId = str(input, "workflow_id");
  if (!reason || !workflowId || !isAdminConfigured()) return null;
  const { data } = await getSupabaseAdmin()
    .from("n8n_workflow_versions")
    .select("id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("workflow_id", workflowId)
    .eq("reason", reason)
    .eq("created_by", ctx.user.id)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(1);
  return data?.[0]?.id ?? null;
}

/**
 * Keeps the reverse of an approved step that worked. Returns what the chat card shows, or null when
 * the step can't be undone (or undo isn't set up: nothing breaks).
 */
export async function recordUndo(input: {
  ctx: AppContext;
  conversationId: string;
  toolUseId: string;
  toolName: string;
  toolInput: Input;
  result: string;
  facts: UndoFacts;
  /** When the step started (to find the copy an n8n step kept). */
  startedAt: string;
}): Promise<{ id: string; label: string } | null> {
  if (!isAdminConfigured()) return null;
  try {
    const facts = { ...input.facts };
    if (N8N_REASON[input.toolName] && str(input.toolInput, "workflow_id")) facts.n8nVersionId = await n8nKeptVersion(input.toolName, input.toolInput, input.ctx, input.startedAt);
    const plan = undoPlan(input.toolName, input.toolInput, input.result, facts);
    if (!plan) return null;
    const { data, error } = await getSupabaseAdmin()
      .from("action_undos")
      .insert({
        workspace_id: input.ctx.workspace.id,
        conversation_id: input.conversationId,
        tool_use_id: input.toolUseId,
        tool_name: input.toolName,
        label: plan.label.slice(0, 200),
        undo_tool: plan.tool,
        undo_input: plan.input as unknown as Json,
        status: "available",
        created_by: input.ctx.user.id,
        expires_at: new Date(Date.now() + UNDO_DAYS * 86_400_000).toISOString(),
      })
      .select("id")
      .single();
    if (error) {
      // 23505: already kept for this step (a repeated result)
      if (!isMissingTable(error) && error.code !== "23505") console.error("[undo] record", error.message);
      return null;
    }
    return { id: data.id, label: plan.label };
  } catch (error) {
    console.error("[undo] record", error);
    return null;
  }
}

const manager = (ctx: AppContext) => ctx.workspace.role === "owner" || ctx.workspace.role === "admin";

type Row = { id: string; label: string; tool_name: string; tool_use_id: string; created_at: string; status: string; error: string | null; created_by: string | null; expires_at: string; conversation_id: string | null };

const toUndoRow = (r: Row): UndoRow => ({ id: r.id, label: r.label, toolName: r.tool_name, createdAt: r.created_at, status: r.status as UndoRow["status"], error: r.error });

/** Undos in this workspace from the last 7 days, newest first (members see their own; owners and admins all). */
export async function listUndos(ctx: AppContext, opts: { conversationId?: string } = {}): Promise<(UndoRow & { canUndo: boolean; toolUseId: string; conversationId: string | null })[]> {
  if (!isAdminConfigured() || ctx.workspace.role === "viewer") return [];
  let query = getSupabaseAdmin()
    .from("action_undos")
    .select("id, label, tool_name, tool_use_id, created_at, status, error, created_by, expires_at, conversation_id")
    .eq("workspace_id", ctx.workspace.id)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(50);
  if (!manager(ctx)) query = query.eq("created_by", ctx.user.id);
  if (opts.conversationId && UUID.test(opts.conversationId)) query = query.eq("conversation_id", opts.conversationId);
  const { data, error } = await query;
  if (error) {
    if (isMissingTable(error)) return [];
    throw new UndoError(error.message, 500);
  }
  return (data ?? []).map((r: Row) => ({ ...toUndoRow(r), canUndo: r.status === "available", toolUseId: r.tool_use_id, conversationId: r.conversation_id }));
}

/** Runs an undo as `ctx` (claimed first, so two clicks run it once). */
export async function runUndo(ctx: AppContext, id: string, runner: UndoRunner): Promise<{ ok: boolean; message: string }> {
  if (!isAdminConfigured()) throw new UndoError("Undo isn't set up on this server yet (the server's SUPABASE_SECRET_KEY is missing).", 503);
  if (ctx.workspace.role === "viewer") throw new UndoError("Viewers can't undo actions. Ask an admin.", 403);
  if (!UUID.test(id)) throw new UndoError("That undo wasn't found.", 404);
  const db = getSupabaseAdmin();
  const { data: row, error } = await db
    .from("action_undos")
    .select("id, label, tool_name, created_at, status, error, created_by, expires_at, conversation_id, undo_tool, undo_input")
    .eq("id", id)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
  if (error) throw isMissingTable(error) ? new UndoError(UNDO_NOT_SET_UP, 503) : new UndoError(error.message, 500);
  if (!row) throw new UndoError("That undo wasn't found.", 404);
  if (!manager(ctx) && row.created_by !== ctx.user.id) throw new UndoError("Only owners, admins or the person who approved it can undo this.", 403);
  if (row.status === "done") throw new UndoError("This was already undone.", 409);
  if (row.status === "running") throw new UndoError("This is being undone right now.", 409);
  if (row.status === "failed") throw new UndoError(`Undo was tried and didn't work${row.error ? `: ${row.error}` : ""}. Ask Baba to fix it by hand.`, 409);
  if (new Date(row.expires_at).getTime() <= Date.now()) throw new UndoError(`Undo is only offered for ${UNDO_DAYS} days after the action.`, 410);

  const { data: claimed } = await db.from("action_undos").update({ status: "running", done_by: ctx.user.id }).eq("id", id).eq("workspace_id", ctx.workspace.id).eq("status", "available").select("id").maybeSingle();
  if (!claimed) throw new UndoError("This is being undone right now.", 409);

  let sessionId = "";
  if (row.conversation_id) {
    const { data: conversation } = await db.from("conversations").select("claude_session_id").eq("id", row.conversation_id).eq("workspace_id", ctx.workspace.id).maybeSingle();
    sessionId = conversation?.claude_session_id ?? "";
  }
  const result = await runner(row.undo_tool, (row.undo_input ?? {}) as Input, { workspaceId: ctx.workspace.id, sessionId, conversationId: row.conversation_id ?? "", ctx }).catch(
    (e: unknown): ToolResult => ({ text: e instanceof Error ? e.message : "unknown error", isError: true }),
  );
  const firstLine = result.text.split("\n")[0].slice(0, 500);
  await db
    .from("action_undos")
    .update({ status: result.isError ? "failed" : "done", done_at: new Date().toISOString(), error: result.isError ? firstLine : null })
    .eq("id", id);
  await audit({
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    workspaceId: ctx.workspace.id,
    action: "baba.action_undone",
    targetType: "action_undo",
    targetId: id,
    details: { tool: row.tool_name, undo_tool: row.undo_tool, ok: !result.isError },
  });
  return result.isError ? { ok: false, message: `Undo didn't work: ${firstLine}` } : { ok: true, message: `Undone: ${row.label}.` };
}

/** For Baba: approved_actions (the list) — text. */
export async function undosForBaba(ctx: AppContext) {
  if (ctx.workspace.role === "viewer") return { text: "Viewers can't see or undo approved actions.", isError: true };
  return { text: undoListText(await listUndos(ctx)), isError: false };
}
