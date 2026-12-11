import { listTrusts, revokeTrust } from "@/lib/baba/trusted-actions";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const workspaceParam = (value: unknown) => (typeof value === "string" && UUID.test(value) ? value : undefined);

/**
 * GET /api/baba/trusted-actions?workspaceId=… — the steps Baba may do without asking in this
 * workspace (see lib/baba/trusted-actions). Every member can see the list.
 */
export async function GET(request: Request) {
  const ctx = await getAppContext(workspaceParam(new URL(request.url).searchParams.get("workspaceId")));
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  return Response.json(await listTrusts(ctx), { headers: { "Cache-Control": "no-store" } });
}

/** DELETE /api/baba/trusted-actions — body: { workspaceId?, id }. Owners and admins only. */
export async function DELETE(request: Request) {
  const body = (await request.json().catch(() => null)) as { workspaceId?: unknown; id?: unknown } | null;
  if (!body || typeof body.id !== "string" || !UUID.test(body.id)) return Response.json({ error: "Invalid request." }, { status: 400 });
  const ctx = await getAppContext(workspaceParam(body.workspaceId));
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const result = await revokeTrust(ctx, body.id);
  return result.ok ? Response.json({ ok: true }) : Response.json({ error: result.error }, { status: result.status });
}
