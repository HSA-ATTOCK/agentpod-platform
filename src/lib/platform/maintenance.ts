import "server-only";
import { routes } from "@/config/routes";
import { sendEmail } from "@/lib/email/mailer";
import { backOnlineEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";

/**
 * "We're back" emails: only people who tried to use Baba while maintenance mode was on get one,
 * once, when an administrator turns maintenance off (table maintenance_visitors).
 */

/** Remembers that this person ran into maintenance. Never throws: it must not break the page they see. */
export async function noteMaintenanceVisitor(userId: string, email: string | null | undefined) {
  if (!email || !isAdminConfigured()) return;
  try {
    const { error } = await getSupabaseAdmin()
      .from("maintenance_visitors")
      .upsert({ user_id: userId, email, last_seen_at: new Date().toISOString(), notified_at: null }, { onConflict: "user_id" });
    if (error) console.error("[maintenance] couldn't remember a visitor:", error.message);
  } catch (error) {
    console.error("[maintenance] couldn't remember a visitor:", error instanceof Error ? error.message : error);
  }
}

/** How many people will get the "we're back" email when maintenance is turned off. */
export async function maintenanceVisitorsWaiting() {
  if (!isAdminConfigured()) return 0;
  const { count } = await getSupabaseAdmin().from("maintenance_visitors").select("user_id", { count: "exact", head: true }).is("notified_at", null);
  return count ?? 0;
}

/**
 * Emails everyone waiting that Baba is back. Each row is claimed (notified_at set) before its email
 * goes out, so two saves at once never email anyone twice; a person whose email couldn't be sent
 * stays waiting, for the next time maintenance is turned off.
 */
export async function emailMaintenanceVisitors(): Promise<{ sent: number; failed: number }> {
  if (!isAdminConfigured()) return { sent: 0, failed: 0 };
  const db = getSupabaseAdmin();
  const claimedAt = new Date().toISOString();
  const { data, error } = await db.from("maintenance_visitors").update({ notified_at: claimedAt }).is("notified_at", null).select("user_id, email");
  if (error) {
    console.error("[maintenance] couldn't read who to email:", error.message);
    return { sent: 0, failed: 0 };
  }
  const url = `${serverOrigin()}${routes.ask}`;
  let sent = 0;
  let failed = 0;
  for (const row of data ?? []) {
    if (await sendEmail(backOnlineEmail({ to: row.email, url }))) {
      sent++;
    } else {
      failed++;
      // Only if nothing changed since (they didn't run into a new maintenance meanwhile)
      await db.from("maintenance_visitors").update({ notified_at: null }).eq("user_id", row.user_id).eq("notified_at", claimedAt);
    }
  }
  if (failed) console.error(`[maintenance] ${failed} "we're back" email(s) couldn't be sent; they'll be tried the next time maintenance is turned off.`);
  return { sent, failed };
}
