import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { draftReviewReply, ReviewError } from "@/lib/integrations/google/review-replies";

const headers = { "Cache-Control": "no-store" };
export const maxDuration = 60;

/** POST { location, reviewId, tone }: a reply drafted by Claude Haiku for the owner to check (nothing is posted). */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return Response.json(await draftReviewReply(ctx, body), { headers });
  } catch (error) {
    if (error instanceof ReviewError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[reviews]", error instanceof Error ? error.message : error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500, headers });
  }
}
