import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { connectVercel, disconnectVercel, setVercelTeam, vercelSummary } from "@/lib/integrations/vercel";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * The workspace's Vercel connection (owners and admins).
 * GET    → what's connected (never the token)
 * POST   { token, teamId? } → checks the token with Vercel and saves it encrypted
 * PATCH  { teamId | null } → which team new projects go to (null = personal account)
 * DELETE → removes the connection
 * The token comes from the secure box only: it's never echoed back, logged, or sent to the AI.
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (!canManage(ctx.workspace.role)) return { error: Response.json({ error: "Only owners and admins can manage the Vercel connection." }, { status: 403 }) };
  if (!isAdminConfigured()) return { error: Response.json({ error: "Tokens can't be stored securely on this server yet (SUPABASE_SECRET_KEY is missing)." }, { status: 503 }) };
  return { ctx };
}

const failed = (e: unknown, fallback: string, status = 400) => Response.json({ error: e instanceof Error ? e.message : fallback }, { status });

export async function GET() {
  const { ctx, error } = await gate();
  if (error) return error;
  return Response.json({ connection: await vercelSummary(ctx.workspace.id) });
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { token?: unknown; teamId?: unknown };
  if (typeof body.token !== "string" || !body.token.trim()) return Response.json({ error: "Paste the Vercel token first." }, { status: 400 });
  try {
    const teamId = typeof body.teamId === "string" ? body.teamId : body.teamId === null ? null : undefined;
    return Response.json(await connectVercel({ ctx, token: body.token, teamId }));
  } catch (e) {
    return failed(e, "Couldn't connect Vercel.");
  }
}

export async function PATCH(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { teamId?: unknown };
  if (body.teamId !== null && typeof body.teamId !== "string") return Response.json({ error: "Missing teamId." }, { status: 400 });
  try {
    return Response.json(await setVercelTeam(ctx, body.teamId || null));
  } catch (e) {
    return failed(e, "Couldn't change the team.");
  }
}

export async function DELETE() {
  const { ctx, error } = await gate();
  if (error) return error;
  try {
    await disconnectVercel(ctx);
    return Response.json({ ok: true });
  } catch (e) {
    return failed(e, "Couldn't disconnect Vercel.", 500);
  }
}
