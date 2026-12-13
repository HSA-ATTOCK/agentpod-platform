import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { createReviewLink, ReviewError, reviewState, setReviewCommentDone, stopReviewLink } from "@/lib/sites/review-server";

const headers = { "Cache-Control": "no-store" };

/**
 * Client review link for one website (the website page → Client review).
 * GET: the working link and the client comments. POST: a new link (the old one stops working).
 * DELETE: stop the link. PATCH { comment, done }: tick a comment off or back on.
 * Everyone in the workspace can read; Viewers can't share links or tick comments off.
 */
async function run(request: Request, params: Promise<{ id: string }>, work: (ctx: NonNullable<Awaited<ReturnType<typeof getAppContext>>>, siteId: string) => Promise<unknown>) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const { id } = await params;
  try {
    return Response.json(await work(ctx, id), { headers });
  } catch (error) {
    if (error instanceof ReviewError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[site review]", error instanceof Error ? error.message : error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500, headers });
  }
}

export function GET(request: Request, { params }: RouteContext<"/api/sites/[id]/review">) {
  return run(request, params, (ctx, id) => reviewState(ctx, id));
}

export function POST(request: Request, { params }: RouteContext<"/api/sites/[id]/review">) {
  return run(request, params, async (ctx, id) => ({ link: await createReviewLink(ctx, id) }));
}

export function DELETE(request: Request, { params }: RouteContext<"/api/sites/[id]/review">) {
  return run(request, params, async (ctx, id) => {
    await stopReviewLink(ctx, id);
    return { link: null };
  });
}

export function PATCH(request: Request, { params }: RouteContext<"/api/sites/[id]/review">) {
  return run(request, params, async (ctx, id) => {
    const body = (await request.json().catch(() => ({}))) as { comment?: unknown; done?: unknown };
    await setReviewCommentDone(ctx, typeof body.comment === "string" ? body.comment : "", body.done !== false);
    return reviewState(ctx, id);
  });
}
