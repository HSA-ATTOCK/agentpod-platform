import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { CompareError, compareVersions, versionScreenshots } from "@/lib/sites/compare";

const headers = { "Cache-Control": "no-store" };
export const maxDuration = 120;

/**
 * Compare two saved versions of a website (the website page → Compare versions).
 * GET ?from=3&to=4: what changed, file by file and line by line.
 * GET ?from=3&to=4&page=index.html: pictures of that page in both versions.
 * Anyone in the workspace can look.
 */
export async function GET(request: Request, { params }: RouteContext<"/api/sites/[id]/compare">) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  try {
    const page = query.get("page");
    const result = page ? await versionScreenshots(ctx, id, query.get("from"), query.get("to"), page) : await compareVersions(ctx, id, query.get("from"), query.get("to"));
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof CompareError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[compare versions]", error instanceof Error ? error.message : error);
    return Response.json({ error: "Those versions couldn't be compared. Please try again." }, { status: 500, headers });
  }
}
