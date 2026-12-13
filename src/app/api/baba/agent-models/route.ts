import { loadConversation } from "@/lib/baba/conversations";
import { chatAgents, readChatTeam, saveAgentPick } from "@/lib/baba/agent-models";
import { parseChatModel } from "@/lib/baba/chat-models";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const workspaceParam = (value: unknown) => (typeof value === "string" && UUID.test(value) ? value : undefined);

/**
 * GET /api/baba/agent-models?workspaceId=…&conversation=…
 * Baba's agents, the admin's model for each, and the models picked for them in this chat
 * (see lib/baba/agent-models).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const ctx = await getAppContext(workspaceParam(url.searchParams.get("workspaceId")));
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const conversation = await loadConversation(ctx, url.searchParams.get("conversation"));
  if (!conversation) return Response.json({ error: "Conversation not found." }, { status: 404 });
  const [agents, team] = await Promise.all([chatAgents(), readChatTeam(conversation.id)]);
  return Response.json({ available: team.available, agents, picks: team.picks }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * PUT /api/baba/agent-models — body: { workspaceId?, conversationId, agentKey, pick: { model, effort } | null }
 * Sets one agent's model in this chat, from its next message (members and above, not viewers).
 * pick null: the agent follows the chat's model again.
 */
export async function PUT(request: Request) {
  const body = (await request.json().catch(() => null)) as { workspaceId?: unknown; conversationId?: unknown; agentKey?: unknown; pick?: unknown } | null;
  if (!body || typeof body.agentKey !== "string") return Response.json({ error: "Invalid request." }, { status: 400 });
  const ctx = await getAppContext(workspaceParam(body.workspaceId));
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  if (ctx.workspace.role === "viewer") return Response.json({ error: "Viewers can't change a chat's models." }, { status: 403 });
  const pick = parseChatModel(body.pick);
  if (body.pick !== null && pick === null) return Response.json({ error: "Unknown model or effort." }, { status: 400 });
  const conversation = await loadConversation(ctx, body.conversationId);
  if (!conversation) return Response.json({ error: "Conversation not found." }, { status: 404 });
  const saved = await saveAgentPick(conversation.id, body.agentKey, pick);
  return saved.ok ? Response.json({ ok: true, picks: saved.picks }) : Response.json({ error: saved.error }, { status: saved.status });
}
