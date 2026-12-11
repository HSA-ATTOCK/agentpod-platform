import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { myFeedback, saveFeedback } from "@/lib/feedback/feedback";
import { rateLimited } from "@/lib/rate-limit";

/**
 * Likes and dislikes on Baba's messages (the thumbs under each reply), for the signed-in person.
 *
 * GET  ?conversationId=…  → { feedback: { [itemId]: { rating, note } } }
 * POST { conversationId, itemId, rating: "up" | "down" | null, note?, message?, request? }
 *      → { rating, note }. rating null takes it away. `message` and `request` are only used when
 *      the message isn't saved in the chat yet.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const conversationId = new URL(request.url).searchParams.get("conversationId") ?? "";
  if (!UUID.test(conversationId)) return Response.json({ error: "Which chat?" }, { status: 400 });
  return Response.json({ feedback: await myFeedback(ctx, conversationId) });
}

export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const wait = rateLimited(`feedback:${ctx.user.id}`, 60, 60_000);
  if (wait) return Response.json({ error: `Too many at once. Try again in ${wait}s.` }, { status: 429 });

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const conversationId = typeof body.conversationId === "string" ? body.conversationId : "";
  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  if (!UUID.test(conversationId)) return Response.json({ error: "Which chat?" }, { status: 400 });
  if (!itemId || itemId.length > 100) return Response.json({ error: "Which message?" }, { status: 400 });
  if (body.rating !== "up" && body.rating !== "down" && body.rating !== null) return Response.json({ error: "Like or dislike?" }, { status: 400 });

  try {
    const saved = await saveFeedback(ctx, {
      conversationId,
      itemId,
      rating: body.rating,
      note: typeof body.note === "string" ? body.note : "",
      fallback: { message: body.message, request: body.request },
    });
    return Response.json(saved);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Couldn't save that." }, { status: 400 });
  }
}
