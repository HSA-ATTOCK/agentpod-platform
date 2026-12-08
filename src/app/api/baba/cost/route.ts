import { babaGate, loadConversation, notFound } from "@/lib/baba/conversations";
import { costBreakdown } from "@/lib/baba/cost-breakdown";
import { errorMessage } from "@/lib/baba/server";

/**
 * GET /api/baba/cost?conversation=… — where a chat's money went, by agent and sub-task
 * (see lib/baba/cost-breakdown). Anyone who can see the chat can see this.
 */
export async function GET(request: Request) {
  const gate = await babaGate({ write: false });
  if (!gate.ok) return gate.response;
  const conversation = await loadConversation(gate.ctx, new URL(request.url).searchParams.get("conversation"));
  if (!conversation) return notFound();
  if (!conversation.claude_session_id) return Response.json({ error: "This chat hasn't cost anything yet." }, { status: 404 });
  try {
    const breakdown = await costBreakdown(conversation.claude_session_id, conversation.cost_cents);
    return Response.json(breakdown, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json({ error: `Couldn't get the breakdown from Claude just now: ${errorMessage(error)}` }, { status: 502 });
  }
}
