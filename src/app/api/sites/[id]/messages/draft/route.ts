import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { DraftError, draftReply } from "@/lib/sites/reply-draft";

const headers = { "Cache-Control": "no-store" };
export const maxDuration = 60;

/**
 * POST { submissionId, tone: "friendly" | "formal" | "short" }: a reply draft for one website form
 * message (the website page → Form messages → Draft a reply). Owners and admins only; nothing is sent.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/sites/[id]/messages/draft">) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const { id } = await params;
  const body = (await request.json().catch(() => ({}))) as { submissionId?: unknown; tone?: unknown };
  try {
    return Response.json(await draftReply(ctx, id, body.submissionId, body.tone), { headers });
  } catch (error) {
    if (error instanceof DraftError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[reply draft]", error instanceof Error ? error.message : error);
    return Response.json({ error: "The reply couldn't be drafted. Please try again." }, { status: 500, headers });
  }
}
