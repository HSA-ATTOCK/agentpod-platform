import { undoApprovedAction } from "@/lib/baba/custom-tools";
import { listUndos, UndoError } from "@/lib/baba/undo";
import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { rateLimitedShared, tooManyRequests } from "@/lib/rate-limit";

const headers = { "Cache-Control": "no-store" };
/** Undoing a live-website publish can take a few minutes. */
export const maxDuration = 300;

/**
 * Undo for approved actions (lib/baba/undo.ts).
 * GET ?conversationId=: what can be undone (last 7 days; members see their own). POST { id }: undo one.
 */
export async function GET(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const conversationId = new URL(request.url).searchParams.get("conversationId") ?? undefined;
  try {
    return Response.json({ undos: await listUndos(ctx, { conversationId }) }, { headers });
  } catch (error) {
    console.error("[baba/undo] list", error instanceof Error ? error.message : error);
    return Response.json({ error: "Couldn't load what can be undone." }, { status: 500, headers });
  }
}

export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const wait = await rateLimitedShared(`undo:${ctx.user.id}`, 20, 10 * 60_000);
  if (wait) return tooManyRequests(wait);
  const body = (await request.json().catch(() => ({}))) as { id?: unknown };
  try {
    const result = await undoApprovedAction(ctx, typeof body.id === "string" ? body.id : "");
    return Response.json(result.ok ? { ok: true, message: result.message } : { error: result.message }, { status: result.ok ? 200 : 502, headers });
  } catch (error) {
    if (error instanceof UndoError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[baba/undo]", error instanceof Error ? error.message : error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500, headers });
  }
}
