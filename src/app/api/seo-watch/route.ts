import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { SeoWatchError, sendSeoWatchNow, seoWatchSetting, setSeoWatch } from "@/lib/seo/seo-watch";

const headers = { "Cache-Control": "no-store" };
export const maxDuration = 120;

/**
 * The weekly SEO watch for the current workspace.
 * GET: whether it's on. PATCH { enabled }: turn it on or off. POST: send this week's now.
 * Changing and sending are for owners and admins.
 */
async function run(work: (ctx: NonNullable<Awaited<ReturnType<typeof getAppContext>>>) => Promise<unknown>) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  try {
    return Response.json(await work(ctx), { headers });
  } catch (error) {
    if (error instanceof SeoWatchError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[seo watch]", error instanceof Error ? error.message : error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500, headers });
  }
}

export function GET() {
  return run((ctx) => seoWatchSetting(ctx));
}

export function PATCH(request: Request) {
  return run(async (ctx) => setSeoWatch(ctx, ((await request.json().catch(() => ({}))) as { enabled?: unknown }).enabled));
}

export function POST() {
  return run((ctx) => sendSeoWatchNow(ctx));
}
