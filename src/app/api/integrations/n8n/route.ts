import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { connectN8n, disconnectN8n, n8nSummary } from "@/lib/integrations/n8n";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * The workspace's n8n connection (owners and admins).
 * GET → what's connected (never the key) · POST { baseUrl, key } → checks them with n8n and saves the key encrypted · DELETE → removes it.
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (!canManage(ctx.workspace.role)) return { error: Response.json({ error: "Only owners and admins can manage the n8n connection." }, { status: 403 }) };
  if (!isAdminConfigured()) return { error: Response.json({ error: "Keys can't be stored securely on this server yet (SUPABASE_SECRET_KEY is missing)." }, { status: 503 }) };
  return { ctx };
}

export async function GET() {
  const { ctx, error } = await gate();
  if (error) return error;
  return Response.json({ connection: await n8nSummary(ctx.workspace.id) });
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { baseUrl?: unknown; key?: unknown };
  if (typeof body.baseUrl !== "string" || !body.baseUrl.trim()) return Response.json({ error: "Paste your n8n address first." }, { status: 400 });
  if (typeof body.key !== "string" || !body.key.trim()) return Response.json({ error: "Paste the n8n API key first." }, { status: 400 });
  try {
    return Response.json(await connectN8n(ctx, { baseUrl: body.baseUrl, key: body.key }));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't connect n8n." }, { status: 400 });
  }
}

export async function DELETE() {
  const { ctx, error } = await gate();
  if (error) return error;
  try {
    await disconnectN8n(ctx);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't disconnect n8n." }, { status: 500 });
  }
}
