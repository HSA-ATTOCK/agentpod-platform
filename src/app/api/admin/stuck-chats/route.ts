import { adminGate } from "@/lib/platform/admin";
import { checkChat, fixStuckChat, listStuckChats } from "@/lib/platform/stuck-chats";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Asking Claude about up to 60 chats takes a few seconds. */
export const maxDuration = 60;

/**
 * GET /api/admin/stuck-chats — platform admins only. Checks the chats that look active with Claude and
 * returns the stuck ones (Admin → System health). With ?conversationId= it checks that one chat (the admin chat view).
 */
export async function GET(request: Request) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const conversationId = new URL(request.url).searchParams.get("conversationId");
  try {
    if (conversationId) {
      if (!UUID.test(conversationId)) return Response.json({ error: "Not found." }, { status: 404 });
      const check = await checkChat(conversationId);
      return check ? Response.json({ check }) : Response.json({ error: "Not found." }, { status: 404 });
    }
    return Response.json(await listStuckChats());
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "The check stopped." }, { status: 500 });
  }
}

/** POST /api/admin/stuck-chats — body: { conversationId }. Checks the chat again and fixes it if it's still stuck. */
export async function POST(request: Request) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const { conversationId } = (await request.json().catch(() => ({}))) as { conversationId?: unknown };
  if (typeof conversationId !== "string" || !UUID.test(conversationId)) return Response.json({ error: "Not found." }, { status: 404 });
  try {
    const result = await fixStuckChat(conversationId, { id: gate.ctx.user.id, email: gate.ctx.user.email });
    return result.ok ? Response.json(result) : Response.json({ error: result.error }, { status: 409 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Couldn't fix it." }, { status: 500 });
  }
}
