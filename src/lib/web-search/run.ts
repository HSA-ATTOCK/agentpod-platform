import "server-only";
import { getClaude } from "@/lib/baba/server";
import { rateLimitedShared } from "@/lib/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { searchWeb } from "./search-web.mjs";

/**
 * search_web for Baba, its specialists and custom agents (see search-web.mjs for why it runs here).
 * The search is a separate Claude request, so its session's cost doesn't include it: the cost is
 * added to the chat's running task, so it counts towards the workspace's daily and monthly limits.
 */
export async function runWebSearch(scope: { workspaceId: string; userId: string; conversationId: string }, query: string) {
  // Each search costs about a cent: a runaway loop stops here
  const wait = await rateLimitedShared(`web-search:${scope.workspaceId}`, 100, 60 * 60_000);
  if (wait) return { text: `Too many web searches this hour. Try again in ${Math.ceil(wait / 60)} minutes.`, isError: true };
  const result = await searchWeb(getClaude(), query);
  // Whole cents, rounded up (one search is about a cent)
  const cents = result.costUsd > 0 ? Math.max(1, Math.ceil(result.costUsd * 100)) : 0;
  if (cents > 0) await charge(scope, cents).catch((error: unknown) => console.error("[web-search] cost", error instanceof Error ? error.message : error));
  return { text: result.text, isError: result.isError };
}

async function charge(scope: { workspaceId: string; userId: string; conversationId: string }, cents: number) {
  const db = getSupabaseAdmin();
  const { data: running } = await db.from("tasks").select("id, cost_cents").eq("conversation_id", scope.conversationId).order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (running) {
    const { error } = await db.from("tasks").update({ cost_cents: running.cost_cents + cents }).eq("id", running.id);
    if (error) throw new Error(error.message);
    return;
  }
  // No task to add it to: its own row (written by the server, like the fresh-chat summary's)
  const now = new Date().toISOString();
  const { error } = await db.from("tasks").insert({
    workspace_id: scope.workspaceId,
    conversation_id: scope.conversationId,
    created_by: scope.userId,
    request: "Web search",
    status: "succeeded",
    cost_cents: cents,
    finished_at: now,
    agents: ["Baba"],
  });
  if (error) throw new Error(error.message);
}
