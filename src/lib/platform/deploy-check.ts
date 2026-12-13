import "server-only";
import { routes } from "@/config/routes";
import { sendEmail } from "@/lib/email/mailer";
import { babaNoticeEmail } from "@/lib/email/templates";
import { serverOrigin } from "@/lib/origin";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";
import { audit, notifyInApp, platformAdmins } from "./account";
import { readTeamInstructions } from "./admin-data";
import { missingDatabaseUpdates } from "./db-updates";
import { nextDeployNotice, type LastNotice } from "./deploy-check-core";
import { liveRelease } from "./release";

const ACTION = "platform.deploy_notice";

/**
 * After a deploy (and then hourly, from the scheduler): if database updates haven't been run or the
 * agents on Claude still have older instructions, tells the platform admins (bell, phone, email) with
 * the exact steps. Each notice is remembered in the audit log, so restarts and other servers don't
 * send it again; a reminder that still applies comes back once a day. Never throws.
 */
export async function checkAfterDeploy(now = Date.now()) {
  if (!isAdminConfigured()) return null;
  try {
    const db = getSupabaseAdmin();
    const { error: dbError } = await db.from("platform_settings").select("id").eq("id", 1).single();
    if (dbError) return null; // the database itself isn't answering: Admin → Errors already says so
    const missingUpdates = await missingDatabaseUpdates((table) => db.from(table as keyof Database["public"]["Tables"]).select("*").limit(0));
    const team = await readTeamInstructions();
    const { data: rows } = await db
      .from("audit_logs")
      .select("details, created_at")
      .eq("action", ACTION)
      .order("created_at", { ascending: false })
      .limit(1);
    const details = (rows?.[0]?.details ?? null) as { kind?: string; key?: string } | null;
    const last: LastNotice | null =
      rows?.[0] && details?.key && (details.kind === "reminder" || details.kind === "ready")
        ? { kind: details.kind, key: details.key, at: Date.parse(rows[0].created_at) }
        : null;
    const notice = nextDeployNotice({ version: liveRelease().version, missingUpdates, instructions: team.state }, last, now);
    if (!notice) return null;

    // Remember it first: a second server checking at the same moment sees it and stays quiet
    await audit({ action: ACTION, targetType: "platform", details: { kind: notice.kind, key: notice.key } });
    const admins = await platformAdmins();
    const link = `${routes.admin}/health`;
    await notifyInApp(
      admins.map((a) => ({ userId: a.id, kind: notice.kind === "ready" ? ("success" as const) : ("warning" as const), title: notice.title, body: notice.message, link })),
    );
    await Promise.all(admins.map((a) => sendEmail(babaNoticeEmail({ to: a.email, title: notice.title, message: notice.message, url: `${serverOrigin()}${link}` }))));
    return notice;
  } catch (error) {
    console.error("[deploy check] couldn't check:", error instanceof Error ? error.message : error);
    return null;
  }
}
