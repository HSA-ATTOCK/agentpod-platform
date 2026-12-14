import { publicStatus } from "@/lib/platform/status";

/**
 * GET /api/status — public, no sign-in: the status page as JSON (overall state, each part of Baba,
 * open and recent notices, 30 days of history). Nothing private. Cached for 30 seconds.
 */
export async function GET() {
  try {
    return Response.json(await publicStatus(), { headers: { "Cache-Control": "public, max-age=30" } });
  } catch (error) {
    console.error("[status]", error instanceof Error ? error.message : error);
    return Response.json({ overall: { state: "outage", label: "The status couldn't be checked" } }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
