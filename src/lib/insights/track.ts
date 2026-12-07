import "server-only";
import { isAdminConfigured } from "@/lib/supabase/admin";
import { insightsDb } from "./db";
import { routePattern } from "./route-pattern";

/**
 * Records one app event for Admin → Insights (e.g. a page view). First-party only: stored in
 * Baba's own database, never sent anywhere else. Holds the page's pattern and true/false flags,
 * never anything typed. Never throws.
 */
export async function trackEvent(event: {
  userId: string | null;
  workspaceId?: string | null;
  name: string;
  page?: string | null;
  props?: Record<string, boolean>;
}): Promise<void> {
  if (!isAdminConfigured()) return;
  try {
    const db = insightsDb();
    const { error } = await db.from("app_events").insert({
      user_id: event.userId,
      workspace_id: event.workspaceId ?? null,
      name: event.name,
      page: event.page ? routePattern(event.page) : null,
      props: event.props ?? {},
    });
    // Missing table (the SQL hasn't been run yet): stay quiet, the app works without it
    if (error && error.code !== "42P01" && error.code !== "PGRST205") console.warn("[insights]", error.message);
    // Now and then, delete page views older than 180 days
    if (Math.random() < 0.002) await db.rpc("prune_app_events");
  } catch (error) {
    console.warn("[insights]", error instanceof Error ? error.message : error);
  }
}
