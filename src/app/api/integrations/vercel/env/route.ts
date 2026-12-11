import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { saveVercelEnv } from "@/lib/integrations/vercel";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * POST /api/integrations/vercel/env — an app's settings from the secure box in the chat.
 * Body: { project, vars: [{ key, value }] }. Saved on the Vercel project as encrypted environment
 * variables; the values are never stored by Baba, echoed back, or sent to the AI.
 */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  if (!canManage(ctx.workspace.role)) return Response.json({ error: "Only owners and admins can change an app's settings." }, { status: 403 });
  if (!isAdminConfigured()) return Response.json({ error: "This server isn't set up for connected tools yet." }, { status: 503 });
  const body = (await request.json().catch(() => ({}))) as { project?: unknown; vars?: unknown };
  const vars = Array.isArray(body.vars)
    ? body.vars.flatMap((v) => (v && typeof v === "object" && typeof (v as { key?: unknown }).key === "string" && typeof (v as { value?: unknown }).value === "string" ? [{ key: (v as { key: string }).key, value: (v as { value: string }).value }] : []))
    : [];
  if (typeof body.project !== "string" || !body.project.trim()) return Response.json({ error: "Missing the project name." }, { status: 400 });
  try {
    return Response.json(await saveVercelEnv(ctx, { project: body.project, vars }));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't save the settings on Vercel." }, { status: 400 });
  }
}
