import { deleteFeedback, reopenFeedback, resolveFeedback } from "@/lib/feedback/feedback";
import { adminGate } from "@/lib/platform/admin";

/**
 * POST /api/admin/feedback — body: { id, action: "resolve" | "reopen" | "delete", note?, notify? }
 * Admin → Feedback. Platform administrators only.
 * "resolve" marks it dealt with; `note` says what was done and `notify` tells the person.
 */
export async function POST(request: Request) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const body = (await request.json().catch(() => ({}))) as { id?: unknown; action?: unknown; note?: unknown; notify?: unknown };
  const id = typeof body.id === "string" ? body.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "Which feedback?" }, { status: 400 });
  try {
    if (body.action === "resolve") await resolveFeedback(gate.ctx, id, typeof body.note === "string" ? body.note : "", body.notify === true);
    else if (body.action === "reopen") await reopenFeedback(gate.ctx, id);
    else if (body.action === "delete") await deleteFeedback(gate.ctx, id);
    else return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error("[admin/feedback]", error instanceof Error ? error.message : error);
    return Response.json({ error: "Couldn't save that. Please try again." }, { status: 500 });
  }
  return Response.json({ ok: true });
}
