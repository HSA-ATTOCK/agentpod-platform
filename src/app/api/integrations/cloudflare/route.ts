import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { cloudflareSummary, connectCloudflare, disconnectCloudflare, setCloudflareAccount } from "@/lib/integrations/cloudflare";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * The workspace's Cloudflare connection (owners and admins).
 * GET → what's connected (never the token) · POST { token, accountId? } → checks it with Cloudflare and saves it
 * encrypted · PATCH { accountId } → use another account the token can reach · DELETE → removes it
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (!canManage(ctx.workspace.role)) return { error: Response.json({ error: "Only owners and admins can manage the Cloudflare connection." }, { status: 403 }) };
  if (!isAdminConfigured()) return { error: Response.json({ error: "Tokens can't be stored securely on this server yet (SUPABASE_SECRET_KEY is missing)." }, { status: 503 }) };
  return { ctx };
}

export async function GET() {
  const { ctx, error } = await gate();
  if (error) return error;
  return Response.json({ connection: await cloudflareSummary(ctx.workspace.id) });
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { token?: unknown; accountId?: unknown };
  if (typeof body.token !== "string" || !body.token.trim()) return Response.json({ error: "Paste the Cloudflare API token first." }, { status: 400 });
  try {
    return Response.json(await connectCloudflare({ ctx, token: body.token, accountId: typeof body.accountId === "string" ? body.accountId : null }));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't connect Cloudflare." }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { accountId?: unknown };
  if (typeof body.accountId !== "string" || !body.accountId) return Response.json({ error: "Pick an account." }, { status: 400 });
  try {
    return Response.json(await setCloudflareAccount(ctx, body.accountId));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't switch the account." }, { status: 400 });
  }
}

export async function DELETE() {
  const { ctx, error } = await gate();
  if (error) return error;
  try {
    await disconnectCloudflare(ctx);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't disconnect Cloudflare." }, { status: 500 });
  }
}
