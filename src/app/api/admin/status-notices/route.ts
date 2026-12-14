import { adminGate } from "@/lib/platform/admin";
import { createNotice, deleteNotice, listNotices, StatusError, updateNotice } from "@/lib/platform/status";

/**
 * Notices on the public status page (Admin → System health → Status page). Platform admins only.
 * GET: the latest 30. POST { title, body, level }: post one. PATCH { id, resolved?, title?, body?, level? }.
 * DELETE { id }.
 */
async function run(work: (ctx: Extract<Awaited<ReturnType<typeof adminGate>>, { ok: true }>["ctx"], body: Record<string, unknown>) => Promise<unknown>, request?: Request) {
  const gate = await adminGate();
  if (!gate.ok) return gate.response;
  const body = request ? ((await request.json().catch(() => ({}))) as Record<string, unknown>) : {};
  try {
    return Response.json(await work(gate.ctx, body), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof StatusError) return Response.json({ error: error.message }, { status: error.status });
    console.error("[status notices]", error instanceof Error ? error.message : error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500 });
  }
}

export function GET() {
  return run((ctx) => listNotices(ctx));
}
export function POST(request: Request) {
  return run((ctx, body) => createNotice(ctx, body), request);
}
export function PATCH(request: Request) {
  return run((ctx, body) => updateNotice(ctx, body.id, body), request);
}
export function DELETE(request: Request) {
  return run((ctx, body) => deleteNotice(ctx, body.id), request);
}
