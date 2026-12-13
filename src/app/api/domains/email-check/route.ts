import { getAppContext } from "@/lib/data/context";
import { checkDomainEmail, DomainCheckError } from "@/lib/domains/email-records-server";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { bodyTooLarge } from "@/lib/rate-limit";

const headers = { "Cache-Control": "no-store" };

/** POST { domain, selectors? }: checks a domain's email records (public DNS only) for the website page's card. */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  if (bodyTooLarge(request, 4000)) return Response.json({ error: "Too much data." }, { status: 413, headers });
  const body = (await request.json().catch(() => ({}))) as { domain?: unknown; selectors?: unknown };
  try {
    const { domain, result } = await checkDomainEmail(ctx, { domain: body.domain, selectors: body.selectors });
    return Response.json({ domain, ...result }, { headers });
  } catch (error) {
    if (error instanceof DomainCheckError) return Response.json({ error: error.message }, { status: error.status, headers });
    console.error("[email check]", error instanceof Error ? error.message : error);
    return Response.json({ error: "The check didn't work. Please try again." }, { status: 500, headers });
  }
}
