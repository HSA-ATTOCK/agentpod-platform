import { getAppContext } from "@/lib/data/context";
import { createTemplate, deleteTemplate, listTemplates } from "@/lib/data/templates-server";
import { maintenanceBlock } from "@/lib/platform/maintenance";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function context(workspaceId: unknown) {
  const ctx = await getAppContext(typeof workspaceId === "string" && UUID.test(workspaceId) ? workspaceId : undefined);
  if (!ctx) return { response: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { response: down };
  return { ctx };
}

/** GET /api/templates?workspaceId= — the workspace's task templates (any member). */
export async function GET(request: Request) {
  const { ctx, response } = await context(new URL(request.url).searchParams.get("workspaceId"));
  if (!ctx) return response;
  return Response.json(await listTemplates(ctx), { headers: { "Cache-Control": "no-store" } });
}

/** POST /api/templates — body: { workspaceId, title, prompt }. Members who can give tasks save a template. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { workspaceId?: unknown; title?: unknown; prompt?: unknown };
  const { ctx, response } = await context(body.workspaceId);
  if (!ctx) return response;
  const result = await createTemplate(ctx, { title: body.title, prompt: body.prompt });
  return "error" in result ? Response.json({ error: result.error }, { status: result.status }) : Response.json(result);
}

/** DELETE /api/templates — body: { workspaceId, id }. */
export async function DELETE(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { workspaceId?: unknown; id?: unknown };
  const { ctx, response } = await context(body.workspaceId);
  if (!ctx) return response;
  if (typeof body.id !== "string" || !UUID.test(body.id)) return Response.json({ error: "That template no longer exists." }, { status: 404 });
  const result = await deleteTemplate(ctx, body.id);
  return "error" in result ? Response.json({ error: result.error }, { status: result.status }) : Response.json(result);
}
