import "server-only";
import { audit } from "@/lib/platform/account";
import { isMissingTable } from "@/lib/platform/db-updates";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import { retentionCutoff } from "./retention";

/**
 * Deletes chats that have had no activity for longer than their workspace keeps them (Settings → Workspace).
 * A chat with a running task, or one waiting for an OK, is never deleted. At most `batch` chats per workspace per run (the
 * scheduler runs it hourly). Returns how many were deleted.
 */
export async function pruneOldChats({ now = Date.now(), batch = 200 } = {}) {
  if (!isAdminConfigured()) return 0;
  const admin = getSupabaseAdmin();
  const { data: rules, error } = await admin.from("workspace_controls").select("workspace_id, retention_days").not("retention_days", "is", null);
  if (error) {
    if (!isMissingTable(error)) console.error("[retention] read", error.message);
    return 0;
  }
  let deleted = 0;
  for (const rule of rules ?? []) {
    const cutoff = retentionCutoff(rule.retention_days, now);
    if (!cutoff) continue;
    const { data: old } = await admin
      .from("conversations")
      .select("id")
      .eq("workspace_id", rule.workspace_id)
      .lt("updated_at", cutoff)
      .order("updated_at", { ascending: true })
      .limit(batch);
    const ids = (old ?? []).map((row) => row.id);
    if (!ids.length) continue;
    const { data: running } = await admin.from("tasks").select("conversation_id").in("conversation_id", ids).in("status", ["running", "needs_approval"]);
    const busy = new Set((running ?? []).map((row) => row.conversation_id));
    const gone = ids.filter((id) => !busy.has(id));
    if (!gone.length) continue;
    const { error: deleteError } = await admin.from("conversations").delete().in("id", gone);
    if (deleteError) {
      console.error("[retention] delete", deleteError.message);
      continue;
    }
    deleted += gone.length;
    await audit({
      workspaceId: rule.workspace_id,
      action: "chats.retention_deleted",
      targetType: "workspace",
      targetId: rule.workspace_id,
      details: { count: gone.length, olderThanDays: rule.retention_days },
    });
  }
  return deleted;
}
