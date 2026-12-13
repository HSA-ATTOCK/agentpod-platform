import "server-only";
import type { AppContext } from "@/lib/data/context";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { checkTemplate, type TaskTemplate } from "@/lib/templates";

const MAX_PER_WORKSPACE = 200;

/** The workspace's templates, newest first. ready is false before the database update is run. */
export async function listTemplates(ctx: AppContext): Promise<{ ready: boolean; templates: TaskTemplate[] }> {
  if (!isAdminConfigured()) return { ready: false, templates: [] };
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("task_templates")
    .select("id, title, prompt, created_by, created_at")
    .eq("workspace_id", ctx.workspace.id)
    .order("created_at", { ascending: false })
    .limit(MAX_PER_WORKSPACE);
  if (error) {
    if (isMissingTable(error)) warnMissingUpdateOnce("Task templates", "task_templates");
    else console.error("[templates] list", error.message);
    return { ready: !isMissingTable(error), templates: [] };
  }
  const people = [...new Set(data.map((t) => t.created_by).filter((id): id is string => Boolean(id)))];
  const { data: profiles } = people.length ? await admin.from("profiles").select("id, full_name, email").in("id", people) : { data: [] };
  const names = new Map((profiles ?? []).map((p) => [p.id, p.full_name || p.email]));
  return {
    ready: true,
    templates: data.map((t) => ({
      id: t.id,
      title: t.title,
      prompt: t.prompt,
      createdBy: t.created_by,
      createdByName: t.created_by ? (names.get(t.created_by) ?? null) : null,
      createdAt: t.created_at,
      mine: t.created_by === ctx.user.id,
    })),
  };
}

export async function createTemplate(ctx: AppContext, input: { title: unknown; prompt: unknown }) {
  if (ctx.workspace.role === "viewer") return { error: "Viewers can't save templates.", status: 403 };
  const checked = checkTemplate(input);
  if (!checked.ok) return { error: checked.error, status: 400 };
  if (!isAdminConfigured()) return { error: "This needs Baba's server key (SUPABASE_SECRET_KEY).", status: 503 };
  const admin = getSupabaseAdmin();
  const { count } = await admin.from("task_templates").select("id", { count: "exact", head: true }).eq("workspace_id", ctx.workspace.id);
  if ((count ?? 0) >= MAX_PER_WORKSPACE) return { error: `A workspace can keep up to ${MAX_PER_WORKSPACE} templates. Remove some first.`, status: 409 };
  const { data, error } = await admin
    .from("task_templates")
    .insert({ workspace_id: ctx.workspace.id, title: checked.title, prompt: checked.prompt, created_by: ctx.user.id })
    .select("id")
    .single();
  if (error) {
    if (isMissingTable(error)) return { error: "Run the database update 20270118090000_workspace_controls.sql first (Admin → System health).", status: 503 };
    console.error("[templates] create", error.message);
    return { error: "Couldn't save the template. Please try again.", status: 500 };
  }
  return { id: data.id };
}

/** The person who saved it, or an owner or admin, can remove a template. */
export async function deleteTemplate(ctx: AppContext, id: string) {
  if (!isAdminConfigured()) return { error: "This needs Baba's server key (SUPABASE_SECRET_KEY).", status: 503 };
  const admin = getSupabaseAdmin();
  const { data: row } = await admin.from("task_templates").select("id, created_by").eq("id", id).eq("workspace_id", ctx.workspace.id).maybeSingle();
  if (!row) return { error: "That template no longer exists.", status: 404 };
  const manager = ctx.workspace.role === "owner" || ctx.workspace.role === "admin";
  if (row.created_by !== ctx.user.id && !manager) return { error: "Only the person who saved it, or an owner or admin, can remove it.", status: 403 };
  const { error } = await admin.from("task_templates").delete().eq("id", id).eq("workspace_id", ctx.workspace.id);
  if (error) return { error: "Couldn't remove it. Please try again.", status: 500 };
  return { ok: true };
}
