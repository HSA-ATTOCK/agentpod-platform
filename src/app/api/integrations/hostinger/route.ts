import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { connectHostinger, disconnectHostinger, hostingerSummary } from "@/lib/integrations/hostinger";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * The workspace's Hostinger connection (owners and admins).
 * GET → what's connected (never the token) · POST { token } → checks it with Hostinger and saves it encrypted · DELETE → removes it
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (!canManage(ctx.workspace.role)) return { error: Response.json({ error: "Only owners and admins can manage the Hostinger connection." }, { status: 403 }) };
  if (!isAdminConfigured()) return { error: Response.json({ error: "Tokens can't be stored securely on this server yet (SUPABASE_SECRET_KEY is missing)." }, { status: 503 }) };
  return { ctx };
}

export async function GET() {
  const { ctx, error } = await gate();
  if (error) return error;
  return Response.json({ connection: await hostingerSummary(ctx.workspace.id) });
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { token?: unknown };
  if (typeof body.token !== "string" || !body.token.trim()) return Response.json({ error: "Paste the Hostinger API token first." }, { status: 400 });
  try {
    return Response.json(await connectHostinger(ctx, body.token));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't connect Hostinger." }, { status: 400 });
  }
}

export async function DELETE() {
  const { ctx, error } = await gate();
  if (error) return error;
  try {
    await disconnectHostinger(ctx);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't disconnect Hostinger." }, { status: 500 });
  }
}
