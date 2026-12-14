import "server-only";
import { runDueWorkflows, schedulerReady } from "./runner";

const EVERY_MS = 60_000;

// Survives hot reloads in development, so there's only ever one timer per server
const state = globalThis as unknown as { __babaScheduler?: ReturnType<typeof setInterval> };

/** Checks for due workflows every minute (and daily briefings every 5 minutes) while the server is running. */
export function startScheduler() {
  if (state.__babaScheduler) return;
  if (!schedulerReady()) {
    console.log(
      "[workflows] Scheduled runs are off: add SUPABASE_SECRET_KEY (and the Baba settings) to .env.local to turn them on.",
    );
    return;
  }
  let lastBriefingCheck = 0;
  let lastDeployCheck = 0;
  // The first daily website check about 5 minutes after start-up (not while the server is starting)
  let lastSiteCheck = Date.now() - 55 * 60_000;
  const tick = () => {
    void runDueWorkflows().catch((error) => console.error("[workflows] check failed:", error));
    // Running tasks nobody follows (after a restart or deploy): follow them, so their tools run
    // and the notifications go out even with the app closed
    void import("@/lib/baba/follower")
      .then(({ followRunningTasks }) => followRunningTasks())
      .catch((error) => console.error("[baba/follow] check failed:", error));
    // Scheduled website changes that are due ("version 4 live on 20 December at 9:00")
    void import("@/lib/sites/scheduled-updates")
      .then(({ runDueSiteUpdates }) => runDueSiteUpdates())
      .catch((error) => console.error("[sites/schedule] check failed:", error));
    // Scheduled social media posts that are due (checked every minute so they go out on time)
    void import("@/lib/integrations/social")
      .then(({ runDueSocialPosts }) => runDueSocialPosts())
      .catch((error) => console.error("[social] check failed:", error));
    // After a deploy (the first check after start-up), then hourly: database updates not run yet or
    // older agent instructions on Claude are sent to the platform admins with the exact steps
    if (Date.now() - lastDeployCheck >= 60 * 60_000) {
      lastDeployCheck = Date.now();
      void import("@/lib/platform/deploy-check")
        .then(({ checkAfterDeploy }) => checkAfterDeploy())
        .catch((error) => console.error("[deploy check] failed:", error));
    }
    // Every website's links, opened again like a visitor once a day: a few links each hour
    if (Date.now() - lastSiteCheck >= 60 * 60_000) {
      lastSiteCheck = Date.now();
      void import("@/lib/sites/link-watch")
        .then(({ checkWebsitesDaily }) => checkWebsitesDaily())
        .catch((error) => console.error("[sites] daily check failed:", error));
      // Old visitor counts: yesterday's visitor ids and counts older than 400 days (cheap delete)
      void import("@/lib/sites/visits")
        .then(({ pruneVisits }) => pruneVisits())
        .catch((error) => console.error("[sites] visitor clean-up failed:", error));
      // Chats older than their workspace keeps them (Settings → Workspace → Keep chats)
      void import("@/lib/baba/retention-job")
        .then(({ pruneOldChats }) => pruneOldChats())
        .catch((error) => console.error("[retention] clean-up failed:", error));
      // Baba support access to customers' workspaces runs out after 24 hours
      void import("@/lib/platform/support-access")
        .then(({ pruneSupportAccess }) => pruneSupportAccess())
        .catch((error) => console.error("[support] clean-up failed:", error));
    }
    // Daily briefings: every 5 minutes is plenty (each goes out once a day)
    if (Date.now() - lastBriefingCheck >= 5 * 60_000) {
      lastBriefingCheck = Date.now();
      void import("@/lib/briefing/briefing")
        .then(({ runDueBriefings }) => runDueBriefings())
        .catch((error) => console.error("[briefing] check failed:", error));
      // Weekly digests (Monday mornings) on the same timer
      void import("@/lib/briefing/digest")
        .then(({ runDueDigests }) => runDueDigests())
        .catch((error) => console.error("[digest] check failed:", error));
      // Monthly reports (the 1st of the month) on the same timer
      void import("@/lib/briefing/monthly")
        .then(({ runDueMonthlyReports }) => runDueMonthlyReports())
        .catch((error) => console.error("[monthly report] check failed:", error));
      // Weekly admin report (Monday mornings, platform administrators) on the same timer
      void import("@/lib/platform/admin-weekly")
        .then(({ runDueAdminReports }) => runDueAdminReports())
        .catch((error) => console.error("[admin report] check failed:", error));
      // Weekly SEO watch (Monday mornings, workspaces with a website) on the same timer
      void import("@/lib/seo/seo-watch")
        .then(({ runDueSeoWatch }) => runDueSeoWatch())
        .catch((error) => console.error("[seo watch] check failed:", error));
      // Pay-as-you-go use to Stripe's meter (only when STRIPE_USAGE_PRICE_ID is set)
      void import("@/lib/billing/usage-billing")
        .then(({ runUsageBilling }) => runUsageBilling())
        .catch((error) => console.error("[usage billing] failed:", error));
      // The status page's own check (every 5 minutes, it skips the other ticks)
      void import("@/lib/platform/status")
        .then(({ recordStatusCheck }) => recordStatusCheck())
        .catch((error) => console.error("[status] check failed:", error));
    }
  };
  // First check shortly after start-up (catches runs missed while the app was off)
  setTimeout(tick, 10_000);
  state.__babaScheduler = setInterval(tick, EVERY_MS);
  console.log("[workflows] Scheduler on: checking for due workflows every minute.");
}
