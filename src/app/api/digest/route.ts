import { sendDigest } from "@/lib/briefing/digest";
import { sendMonthlyReport } from "@/lib/briefing/monthly";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { rateLimitedShared, tooManyRequests } from "@/lib/rate-limit";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";

/**
 * POST /api/digest — the signed-in person's summary emails for the current workspace: the weekly
 * digest, or with kind "monthly" the monthly "what Baba did" report.
 *   { action: "save", enabled: boolean, kind? }  switch it on or off
 *   { action: "send_now", kind? }                 send this week's (or last month's) straight away
 */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const body = (await request.json().catch(() => ({}))) as { action?: string; enabled?: unknown; kind?: unknown };
  const monthly = body.kind === "monthly";
  const what = monthly ? "the monthly report" : "the weekly digest";
  if (ctx.workspace.role === "viewer") return Response.json({ error: `Viewers can't get ${what} in this workspace.` }, { status: 403 });
  if (!isAdminConfigured()) return Response.json({ error: `${monthly ? "The monthly report" : "The weekly digest"} needs the server's secret key (SUPABASE_SECRET_KEY).` }, { status: 503 });
  const db = getSupabaseAdmin();

  if (body.action === "save") {
    if (typeof body.enabled !== "boolean") return Response.json({ error: "Choose on or off." }, { status: 400 });
    const { error } = await db
      .from(body.kind === "monthly" ? "monthly_reports" : "weekly_digests")
      .upsert({ user_id: ctx.user.id, workspace_id: ctx.workspace.id, enabled: body.enabled, updated_at: new Date().toISOString() }, { onConflict: "user_id,workspace_id" });
    if (error) return Response.json({ error: `Couldn't save ${what} setting.` }, { status: 500 });
    return Response.json({ ok: true });
  }

  if (body.action === "send_now") {
    const wait = await rateLimitedShared(`digest:${ctx.user.id}`, 3, 10 * 60_000);
    if (wait) return tooManyRequests(wait);
    return Response.json(monthly ? await sendMonthlyReport(ctx.user.id, ctx.workspace.id) : await sendDigest(ctx.user.id, ctx.workspace.id));
  }

  return Response.json({ error: "Unknown action." }, { status: 400 });
}
