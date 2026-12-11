import { cancelSiteBooking, setBookingPageEnabled } from "@/lib/bookings/bookings";
import { canManage, getAppContext } from "@/lib/data/context";
import { maintenanceBlock } from "@/lib/platform/maintenance";
import { checkCustomDomain, publishProduction, requestCustomDomain } from "@/lib/sites/production";
import { deleteSite, restoreSiteVersion, setSiteStatus, setSubmissionDone } from "@/lib/sites/sites";
import { isAdminConfigured } from "@/lib/supabase/admin";

/**
 * POST /api/sites — body: { action: "restore" | "disable" | "enable" | "delete" | ..., siteId, version? }
 * or { action: "message_done", submissionId, done } to tick off a website form message (an order, a booking),
 * { action: "booking_cancel", siteId, bookingId, reason? } to cancel an online booking (the customer is emailed),
 * { action: "booking_enabled", siteId, enabled } to pause or resume online booking.
 * Owners and admins only.
 */
export async function POST(request: Request) {
  const ctx = await getAppContext();
  if (!ctx) return Response.json({ error: "Please sign in again." }, { status: 401 });
  const down = await maintenanceBlock(ctx);
  if (down) return down;
  if (!canManage(ctx.workspace.role)) return Response.json({ error: "Only owners and admins can manage websites." }, { status: 403 });
  if (!isAdminConfigured()) return Response.json({ error: "Website previews aren't set up on this server." }, { status: 503 });
  const body = (await request.json().catch(() => ({}))) as { action?: string; siteId?: string; version?: number; domain?: string; submissionId?: string; done?: boolean; bookingId?: string; reason?: string; enabled?: boolean };
  const siteId = typeof body.siteId === "string" ? body.siteId : "";
  try {
    switch (body.action) {
      case "restore":
        await restoreSiteVersion(ctx, siteId, Number(body.version));
        break;
      case "disable":
        await setSiteStatus(ctx, siteId, "disabled");
        break;
      case "enable":
        await setSiteStatus(ctx, siteId, "preview");
        break;
      case "delete":
        await deleteSite(ctx, siteId);
        break;
      case "message_done":
        await setSubmissionDone(ctx, String(body.submissionId ?? ""), body.done !== false);
        break;
      case "publish": {
        const live = await publishProduction(ctx, siteId, body.version ? Number(body.version) : undefined);
        return Response.json({ ok: true, url: live.url });
      }
      case "domain_check":
        return Response.json({ ok: true, message: await checkCustomDomain(ctx, siteId) });
      case "domain":
        return Response.json({ ok: true, message: await requestCustomDomain(ctx, siteId, String(body.domain ?? "")) });
      case "booking_cancel": {
        const done = await cancelSiteBooking({ workspaceId: ctx.workspace.id, userId: ctx.user.id }, siteId, String(body.bookingId ?? ""), typeof body.reason === "string" ? body.reason : null);
        return done.ok ? Response.json({ ok: true }) : Response.json({ error: done.message }, { status: 400 });
      }
      case "booking_enabled": {
        const done = await setBookingPageEnabled({ workspaceId: ctx.workspace.id, userId: ctx.user.id }, siteId, body.enabled === true);
        return done.ok ? Response.json({ ok: true }) : Response.json({ error: done.message }, { status: 400 });
      }
      default:
        return Response.json({ error: "Unknown action." }, { status: 400 });
    }
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "That didn't work." }, { status: 400 });
  }
}
