import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { SeoWatchError, siteSeoCheck } from "@/lib/seo/seo-watch";

const headers = { "Cache-Control": "no-store" };

/** GET: the website page → SEO check (problems on the website's current version, no AI). */
export async function GET(_request: Request, { params }: RouteContext<"/api/sites/[id]/seo">) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const { id } = await params;
  try {
    return Response.json(await siteSeoCheck(ctx, id), { headers });
  } catch (error) {
    if (error instanceof SeoWatchError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[seo check]", error instanceof Error ? error.message : error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500, headers });
  }
}
