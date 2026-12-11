import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { cleanProps, isClientEvent } from "@/lib/insights/route-pattern";
import { trackEvent } from "@/lib/insights/track";
import { bodyTooLarge, rateLimited } from "@/lib/rate-limit";

/**
 * POST /api/insights — body: { name: "page_view" | "app_installed" | "app_opened", page, props }
 * From Baba's own pages (src/components/layout/usage-tracker.tsx), for Admin → Insights.
 * Signed-in people only; the page is stored as a pattern (no ids, no query).
 */
export async function POST(request: Request) {
  const done = new Response(null, { status: 204 });
  if (bodyTooLarge(request, 2_000)) return done;
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  if (rateLimited(`insights:${ctx.user.id}`, 120, 60_000)) return done;

  const body = (await request.json().catch(() => null)) as { name?: unknown; page?: unknown; props?: unknown } | null;
  if (!body || !isClientEvent(body.name)) return Response.json({ error: "Unknown event." }, { status: 400 });
  const page = typeof body.page === "string" && body.page.startsWith("/") ? body.page.slice(0, 500) : null;

  await trackEvent({ userId: ctx.user.id, workspaceId: ctx.workspace.id, name: body.name, page, props: cleanProps(body.props) });
  return done;
}
