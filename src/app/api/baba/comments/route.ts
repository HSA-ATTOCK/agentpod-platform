import { babaGate, loadConversation, notFound } from "@/lib/baba/conversations";
import { addComment, listComments, removeComment } from "@/lib/chat/comments-server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET /api/baba/comments?conversationId=&workspaceId= — the chat's comments (any member). */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const gate = await babaGate({ write: false, workspaceId: url.searchParams.get("workspaceId") ?? undefined });
  if (!gate.ok) return gate.response;
  const conversation = await loadConversation(gate.ctx, url.searchParams.get("conversationId"));
  if (!conversation) return notFound();
  return Response.json(await listComments(gate.ctx, conversation.id), { headers: { "Cache-Control": "no-store" } });
}

/** POST /api/baba/comments — body: { workspaceId, conversationId, itemId, body }. Members who can give tasks comment. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { workspaceId?: string; conversationId?: unknown; itemId?: unknown; body?: unknown };
  const gate = await babaGate({ write: true, workspaceId: body.workspaceId });
  if (!gate.ok) return gate.response;
  const conversation = await loadConversation(gate.ctx, body.conversationId);
  if (!conversation) return notFound();
  const result = await addComment(gate.ctx, conversation.id, body.itemId, body.body);
  return "error" in result ? Response.json({ error: result.error }, { status: result.status }) : Response.json(result);
}

/** DELETE /api/baba/comments — body: { workspaceId, id }. */
export async function DELETE(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { workspaceId?: string; id?: unknown };
  const gate = await babaGate({ write: true, workspaceId: body.workspaceId });
  if (!gate.ok) return gate.response;
  if (typeof body.id !== "string" || !UUID.test(body.id)) return Response.json({ error: "That comment no longer exists." }, { status: 404 });
  const result = await removeComment(gate.ctx, body.id);
  return "error" in result ? Response.json({ error: result.error }, { status: result.status }) : Response.json(result);
}
