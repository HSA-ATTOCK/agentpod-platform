import { getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { addSiteLanguage, LanguageError, removeSiteLanguage, siteLanguages } from "@/lib/sites/translate-site";

const headers = { "Cache-Control": "no-store" };
export const maxDuration = 300;

/**
 * A website's languages (the website page → Languages).
 * GET: the languages in the current version. POST { lang }: add (or translate again) as a new version.
 * DELETE { lang }: remove as a new version. Changing them is for owners and admins.
 */
async function run(params: Promise<{ id: string }>, work: (ctx: NonNullable<Awaited<ReturnType<typeof getAppContext>>>, id: string) => Promise<unknown>) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  const { id } = await params;
  try {
    return Response.json(await work(ctx, id), { headers });
  } catch (error) {
    if (error instanceof LanguageError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[site languages]", error instanceof Error ? error.message : error);
    return Response.json({ error: "That didn't work. Please try again." }, { status: 500, headers });
  }
}

export function GET(_request: Request, { params }: RouteContext<"/api/sites/[id]/languages">) {
  return run(params, (ctx, id) => siteLanguages(ctx, id));
}

export function POST(request: Request, { params }: RouteContext<"/api/sites/[id]/languages">) {
  return run(params, async (ctx, id) => addSiteLanguage(ctx, id, ((await request.json().catch(() => ({}))) as { lang?: unknown }).lang));
}

export function DELETE(request: Request, { params }: RouteContext<"/api/sites/[id]/languages">) {
  return run(params, async (ctx, id) => removeSiteLanguage(ctx, id, ((await request.json().catch(() => ({}))) as { lang?: unknown }).lang));
}
