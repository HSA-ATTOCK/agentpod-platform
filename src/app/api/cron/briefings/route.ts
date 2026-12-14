import { timingSafeEqual } from "node:crypto";
import { runDueBriefings } from "@/lib/briefing/briefing";
import { runDueDigests } from "@/lib/briefing/digest";
import { runDueMonthlyReports } from "@/lib/briefing/monthly";
import { runDueAdminReports } from "@/lib/platform/admin-weekly";
import { runDueSeoWatch } from "@/lib/seo/seo-watch";
import { recordStatusCheck } from "@/lib/platform/status";
import { runDueSocialPosts } from "@/lib/integrations/social";
import { pruneOldChats } from "@/lib/baba/retention-job";
import { runUsageBilling } from "@/lib/billing/usage-billing";

export const maxDuration = 300;

/**
 * GET /api/cron/briefings — sends the daily briefings, weekly digests, monthly reports, the weekly admin report, the weekly SEO watch, scheduled social media posts and pay-as-you-go use to Stripe
 * that are due, and deletes chats older than their workspace keeps them, for an external scheduler when the built-in timer is off (BABA_SCHEDULER=off). Call it every 5 minutes
 * or more often: scheduled posts go out at the first call after their time.
 * Needs: Authorization: Bearer <CRON_SECRET>.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const ok = Boolean(secret) && Buffer.byteLength(given) === Buffer.byteLength(secret!) && timingSafeEqual(Buffer.from(given), Buffer.from(secret!));
  if (!ok) return Response.json({ error: "Unauthorized." }, { status: 401 });
  // The status page's own check (every 5 minutes) runs alongside the rest
  const statusCheck = recordStatusCheck().catch((error) => {
    console.error("[status] check failed:", error);
    return { recorded: false };
  });
  const [briefings, digests, monthly, adminReports, seoWatch, social, oldChats, usage] = await Promise.all([
    runDueBriefings(),
    runDueDigests(),
    runDueMonthlyReports(),
    runDueAdminReports().catch((error) => {
      console.error("[admin report] check failed:", error);
      return { sent: 0 };
    }),
    runDueSeoWatch().catch((error) => {
      console.error("[seo watch] check failed:", error);
      return { sent: 0 };
    }),
    runDueSocialPosts(),
    pruneOldChats().catch((error) => {
      console.error("[retention] clean-up failed:", error);
      return 0;
    }),
    // Pay-as-you-go use sent to Stripe (only when STRIPE_USAGE_PRICE_ID is set)
    runUsageBilling().catch((error) => {
      console.error("[usage billing] failed:", error);
      return { sent: 0, failed: 0 };
    }),
  ]);
  const { recorded: statusChecked } = await statusCheck;
  return Response.json({ statusChecked, sent: briefings.sent, digests: digests.sent, monthly: monthly.sent, adminReports: adminReports.sent, seoWatch: seoWatch.sent, posted: social.posted, postFailures: social.failed, oldChatsDeleted: oldChats, usageSent: usage.sent, usageFailed: usage.failed });
}
