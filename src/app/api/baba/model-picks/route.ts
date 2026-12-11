import { loadConversation } from "@/lib/baba/conversations";
import { parseChatModel } from "@/lib/baba/chat-models";
import { readModelPicks, saveModelPick } from "@/lib/baba/model-picks";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const workspaceParam = (value: unknown) => (typeof value === "string" && UUID.test(value) ? value : undefined);

/**
 * GET /api/baba/model-picks?workspaceId=…[&conversation=…]
 * The models picked in Ask Baba, so they follow the person to their other devices
 * (see lib/baba/model-picks).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const ctx = await getAppContext(workspaceParam(url.searchParams.get("workspaceId")));
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const conversation = url.searchParams.get("conversation");
  const picks = await readModelPicks(ctx, conversation && UUID.test(conversation) ? conversation : undefined);
  return Response.json(picks, { headers: { "Cache-Control": "no-store" } });
}

/**
 * PUT /api/baba/model-picks — body: { workspaceId?, conversationId?, pick: { model, effort } | null, clear?: true }
 * With conversationId: the model for that chat from its next message (members and above, not
 * viewers). Without: the person's model for new chats. pick null = Baba's usual setting;
 * clear = no pick (the chat keeps its model; new chats use the usual setting).
 */
export async function PUT(request: Request) {
  const body = (await request.json().catch(() => null)) as { workspaceId?: unknown; conversationId?: unknown; pick?: unknown; clear?: unknown } | null;
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });
  const ctx = await getAppContext(workspaceParam(body.workspaceId));
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;

  const pick = body.clear === true ? undefined : parseChatModel(body.pick);
  if (body.clear !== true && body.pick !== null && pick === null) return Response.json({ error: "Unknown model or effort." }, { status: 400 });

  let conversation: { id: string; workspace_id: string } | null = null;
  if (body.conversationId !== undefined) {
    if (ctx.workspace.role === "viewer") return Response.json({ error: "Viewers can't change a chat's model." }, { status: 403 });
    conversation = await loadConversation(ctx, body.conversationId);
    if (!conversation) return Response.json({ error: "Conversation not found." }, { status: 404 });
  }
  const saved = await saveModelPick(ctx, conversation, pick);
  return saved.ok ? Response.json({ ok: true }) : Response.json({ error: saved.error }, { status: saved.status });
}
