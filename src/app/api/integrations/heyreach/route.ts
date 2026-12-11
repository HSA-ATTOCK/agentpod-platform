import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { connectHeyReach, connectHeyReachOrg, disconnectHeyReach, heyreachOrgSummary, heyreachSummary } from "@/lib/integrations/heyreach";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * The workspace's HeyReach connection (owners and admins).
 * GET → what's connected (never the key) · POST { key } → checks it with HeyReach and saves it encrypted · DELETE → removes it.
 * With org (POST { key, org: true }, DELETE ?org=1): the separate organisation (agency) key instead.
 */
async function gate() {
  const ctx = await getAppContext();
  if (!ctx) return { error: Response.json({ error: "Please sign in again." }, { status: 401 }) };
  const down = await maintenanceBlock(ctx);
  if (down) return { error: down };
  if (!canManage(ctx.workspace.role)) return { error: Response.json({ error: "Only owners and admins can manage the HeyReach connection." }, { status: 403 }) };
  if (!isAdminConfigured()) return { error: Response.json({ error: "Keys can't be stored securely on this server yet (SUPABASE_SECRET_KEY is missing)." }, { status: 503 }) };
  return { ctx };
}

export async function GET() {
  const { ctx, error } = await gate();
  if (error) return error;
  return Response.json({ connection: await heyreachSummary(ctx.workspace.id), org: await heyreachOrgSummary(ctx.workspace.id) });
}

export async function POST(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as { key?: unknown; org?: unknown };
  if (typeof body.key !== "string" || !body.key.trim()) return Response.json({ error: "Paste the HeyReach API key first." }, { status: 400 });
  try {
    return Response.json(body.org === true ? await connectHeyReachOrg(ctx, body.key) : await connectHeyReach(ctx, body.key));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't connect HeyReach." }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const { ctx, error } = await gate();
  if (error) return error;
  try {
    await disconnectHeyReach(ctx, new URL(request.url).searchParams.get("org") === "1");
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't disconnect HeyReach." }, { status: 500 });
  }
}
