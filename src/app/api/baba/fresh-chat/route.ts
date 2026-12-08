import { babaGate, loadConversation, monthlyLimitReached, notFound } from "@/lib/baba/conversations";
import { FreshChatError, startFreshChat } from "@/lib/baba/fresh-chat";
import { errorMessage } from "@/lib/baba/server";

// Summarising a long chat can take a little while
export const maxDuration = 120;

/**
 * POST /api/baba/fresh-chat — body: { conversationId, workspaceId? }
 * "Continue in a fresh chat": summarises the chat and starts a new chat from the summary, which
 * costs much less per message than carrying on in a long chat (see lib/baba/fresh-chat).
 * Returns { conversation: { id, title, updatedAt, createdBy }, item, costCents }.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { conversationId?: unknown; workspaceId?: unknown };
  const gate = await babaGate({ write: true, workspaceId: typeof body.workspaceId === "string" ? body.workspaceId : undefined });
  if (!gate.ok) return gate.response;
  const { ctx } = gate;

  const conversation = await loadConversation(ctx, body.conversationId);
  if (!conversation) return notFound();
  // The summary costs (a little): not once the workspace's spending limit is reached
  const overLimit = await monthlyLimitReached(ctx);
  if (overLimit) return overLimit;

  const { data: row } = await ctx.supabase.from("conversations").select("title").eq("id", conversation.id).maybeSingle();
  try {
    const started = await startFreshChat({ ctx, conversation, title: row?.title ?? "" });
    return Response.json(started);
  } catch (error) {
    if (error instanceof FreshChatError) return Response.json({ error: error.message }, { status: error.status });
    console.error("[baba/fresh-chat]", errorMessage(error));
    return Response.json({ error: `Couldn't start the fresh chat: ${errorMessage(error)}` }, { status: 502 });
  }
}
