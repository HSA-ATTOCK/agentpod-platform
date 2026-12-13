import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { connectGitHub, disconnectGitHub, githubSummary } from "@/lib/integrations/github";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * The workspace's GitHub connection (owners and admins).
 * GET → what's connected (never the token) · POST { token } → checks it with GitHub and saves it encrypted · DELETE → removes it
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (!canManage(ctx.workspace.role)) return { error: Response.json({ error: "Only owners and admins can manage the GitHub connection." }, { status: 403 }) };
  if (!isAdminConfigured()) return { error: Response.json({ error: "Tokens can't be stored securely on this server yet (SUPABASE_SECRET_KEY is missing)." }, { status: 503 }) };
  return { ctx };
}

export async function GET() {
  const { ctx, error } = await gate();
  if (error) return error;
  return Response.json({ connection: await githubSummary(ctx.workspace.id) });
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { token?: unknown };
  if (typeof body.token !== "string" || !body.token.trim()) return Response.json({ error: "Paste the GitHub token first." }, { status: 400 });
  try {
    return Response.json(await connectGitHub(ctx, body.token));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't connect GitHub." }, { status: 400 });
  }
}

export async function DELETE() {
  const { ctx, error } = await gate();
  if (error) return error;
  try {
    await disconnectGitHub(ctx);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't disconnect GitHub." }, { status: 500 });
  }
}
