import { sendDigest } from "@/lib/briefing/digest";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { rateLimitedShared, tooManyRequests } from "@/lib/rate-limit";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";

/**
 * POST /api/digest — the signed-in person's weekly digest email for the current workspace.
 *   { action: "save", enabled: boolean }  switch it on or off
 *   { action: "send_now" }                 send this week's straight away (to see what it looks like)
 */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  if (ctx.workspace.role === "viewer") return Response.json({ error: "Viewers can't get the weekly digest in this workspace." }, { status: 403 });
  if (!isAdminConfigured()) return Response.json({ error: "The weekly digest needs the server's secret key (SUPABASE_SECRET_KEY)." }, { status: 503 });
  const body = (await request.json().catch(() => ({}))) as { action?: string; enabled?: unknown };
  const db = getSupabaseAdmin();

  if (body.action === "save") {
    if (typeof body.enabled !== "boolean") return Response.json({ error: "Choose on or off." }, { status: 400 });
    const { error } = await db
      .from("weekly_digests")
      .upsert({ user_id: ctx.user.id, workspace_id: ctx.workspace.id, enabled: body.enabled, updated_at: new Date().toISOString() }, { onConflict: "user_id,workspace_id" });
    if (error) return Response.json({ error: "Couldn't save the weekly digest setting." }, { status: 500 });
    return Response.json({ ok: true });
  }

  if (body.action === "send_now") {
    const wait = await rateLimitedShared(`digest:${ctx.user.id}`, 3, 10 * 60_000);
    if (wait) return tooManyRequests(wait);
    return Response.json(await sendDigest(ctx.user.id, ctx.workspace.id));
  }

  return Response.json({ error: "Unknown action." }, { status: 400 });
}
