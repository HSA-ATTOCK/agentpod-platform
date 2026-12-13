import { adminGate } from "@/lib/platform/admin";
import { SupportError, joinAsSupport, leaveSupport } from "@/lib/platform/support-access";

/**
 * POST /api/admin/workspaces/[id]/support — platform admins only. Body { action: "join", chatId? }
 * joins the workspace as a member through Baba support (24 hours; its owners are told) and returns
 * the link to its chats; { action: "leave" } leaves it. See src/lib/platform/support-access.ts.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const { id } = await params;
  let body: { action?: unknown; chatId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    if (body.action === "join") {
      return Response.json(await joinAsSupport(gate.ctx, id, typeof body.chatId === "string" ? body.chatId : undefined));
    }
    if (body.action === "leave") {
      await leaveSupport(gate.ctx, id);
      return Response.json({ ok: true });
    }
    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    if (error instanceof SupportError) return Response.json({ error: error.message }, { status: 400 });
    console.error("[admin/support]", error);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
