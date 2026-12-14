import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { listReviews, ReviewError } from "@/lib/integrations/google/review-replies";

const headers = { "Cache-Control": "no-store" };

/** GET: the Google reviews on the workspace's Business Profiles (the Reviews page). */
export async function GET() {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  try {
    return Response.json(await listReviews(ctx), { headers });
  } catch (error) {
    if (error instanceof ReviewError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[reviews]", error instanceof Error ? error.message : error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500, headers });
  }
}
