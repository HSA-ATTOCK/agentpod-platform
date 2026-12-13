import { maintenanceOn } from "@/lib/platform/maintenance";
import { bodyTooLarge, clientIp } from "@/lib/rate-limit";
import { addReviewComment } from "@/lib/sites/review-server";

const headers = { "Cache-Control": "no-store" };

/**
 * POST /api/review/<token> — a client's comment on a website preview, from the review page
 * (/review/<token>). No account: the token in the address is the permission. JSON body
 * { name, body, page?, website? } (website is a hidden field only robots fill in).
 * Paused while Baba is in maintenance mode.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/review/[token]">) {
  if (await maintenanceOn()) return Response.json({ error: "Baba is being updated. Please try again in a few minutes." }, { status: 503, headers: { ...headers, "Retry-After": "300" } });
  if (bodyTooLarge(request, 16_000)) return Response.json({ error: "That comment is too long." }, { status: 413, headers });
  const { token } = await params;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return Response.json({ error: "That didn't work. Please try again." }, { status: 400, headers });
  const result = await addReviewComment(token, body, clientIp(request));
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status, headers });
  return Response.json({ comment: result.comment }, { headers });
}
