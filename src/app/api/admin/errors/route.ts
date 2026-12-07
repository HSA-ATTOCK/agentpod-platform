import { deleteErrorGroup, setErrorResolved } from "@/lib/insights/admin";
import { adminGate } from "@/lib/platform/admin";

/**
 * POST /api/admin/errors — body: { fingerprint, action: "resolve" | "reopen" | "delete" }
 * Admin → Errors. Platform administrators only.
 */
export async function POST(request: Request) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const body = (await request.json().catch(() => ({}))) as { fingerprint?: unknown; action?: unknown };
  const fingerprint = typeof body.fingerprint === "string" ? body.fingerprint : "";
  if (!fingerprint || fingerprint.length > 200) return Response.json({ error: "Missing error." }, { status: 400 });
  try {
    if (body.action === "resolve" || body.action === "reopen") await setErrorResolved(gate.ctx, fingerprint, body.action === "resolve");
    else if (body.action === "delete") await deleteErrorGroup(gate.ctx, fingerprint);
    else return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error("[admin/errors]", error instanceof Error ? error.message : error);
    return Response.json({ error: "Couldn't save that. Please try again." }, { status: 500 });
  }
  return Response.json({ ok: true });
}
