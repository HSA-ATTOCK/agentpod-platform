import type { Metadata } from "next";
import { SettingsView } from "@/components/pages/settings-view";
import type { NotificationPrefs } from "@/config/notifications";
import { isEmailConfigured } from "@/lib/email/mailer";
import { DEFAULT_QUIET_HOURS, parseQuietHours } from "@/lib/push/quiet-hours";
import { requireAppContext } from "@/lib/data/context";
import { getWorkspaceSettings, listInvites, listMembers, modelInfo, monthStart } from "@/lib/data/pages";
import { Suspense } from "react";
import { taskCentsSince } from "@/lib/data/all-rows";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { readControls } from "@/lib/baba/workspace-controls";
import { guardStatus } from "@/lib/baba/spend-guard";

export const metadata: Metadata = { title: "Settings" };

async function SettingsPageContent({ searchParams }: PageProps<"/settings">) {
  const [ctx, params] = await Promise.all([requireAppContext(), searchParams]);
  const [settings, members, invites, monthSpend, monthCount, prefs, claims, briefing, profile, quiet, digest, monthly, controls, spendGuard] = await Promise.all([
    getWorkspaceSettings(ctx),
    listMembers(ctx),
    listInvites(ctx),
    taskCentsSince(ctx.supabase, ctx.workspace.id, monthStart()),
    ctx.supabase.from("tasks").select("id", { count: "exact", head: true }).eq("workspace_id", ctx.workspace.id).gte("started_at", monthStart()),
    ctx.supabase
      .from("notification_preferences")
      .select("prefs")
      .eq("user_id", ctx.user.id)
      .eq("workspace_id", ctx.workspace.id)
      .maybeSingle(),
    ctx.supabase.auth.getClaims(),
    ctx.supabase.from("daily_briefings").select("enabled, send_hour").eq("user_id", ctx.user.id).eq("workspace_id", ctx.workspace.id).maybeSingle(),
    ctx.supabase.from("profiles").select("timezone").eq("id", ctx.user.id).maybeSingle(),
    // Asked separately: before the notification-extras SQL is run these simply come back empty
    ctx.supabase.from("profiles").select("quiet_hours").eq("id", ctx.user.id).maybeSingle(),
    ctx.supabase.from("weekly_digests").select("enabled").eq("user_id", ctx.user.id).eq("workspace_id", ctx.workspace.id).maybeSingle(),
    // Before the monthly-reports SQL is run this comes back empty (the switch shows as off)
    ctx.supabase.from("monthly_reports").select("enabled").eq("user_id", ctx.user.id).eq("workspace_id", ctx.workspace.id).maybeSingle(),
    readControls(ctx.workspace.id),
    guardStatus(ctx.workspace.id).catch(() => ({ ready: false, setting: null, resumedAt: null, check: null })),
  ]);

  const appMetadata = claims.data?.claims.app_metadata as { providers?: string[] } | undefined;

  return (
    <SettingsView
      settings={settings}
      members={members}
      invites={invites}
      myId={ctx.user.id}
      myRole={ctx.workspace.role}
      model={modelInfo()}
      monthSpendCents={monthSpend}
      monthTasks={monthCount.count ?? 0}
      notificationPrefs={(prefs.data?.prefs as NotificationPrefs | null) ?? {}}
      signInMethods={appMetadata?.providers ?? ["email"]}
      emailConfigured={isEmailConfigured()}
      briefing={{ enabled: briefing.data?.enabled ?? false, hour: briefing.data?.send_hour ?? 8 }}
      myTimeZone={profile.data?.timezone ?? "UTC"}
      quietHours={parseQuietHours(quiet.data?.quiet_hours) ?? DEFAULT_QUIET_HOURS}
      weeklyDigest={digest.data?.enabled ?? false}
      monthlyReport={monthly.data?.enabled ?? false}
      controls={controls}
      spendGuard={spendGuard}
      planLimits={{ monthlyLimitUsd: ctx.workspace.limits.monthlyLimitUsd, taskCapUsd: ctx.workspace.limits.taskCapUsd }}
      isPlatformAdmin={ctx.isPlatformAdmin}
      initialTab={typeof params.tab === "string" ? params.tab : undefined}
    />
  );
}

/** Shows a placeholder straight away while this page's data loads. */
export default function SettingsPage(props: PageProps<"/settings">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SettingsPageContent {...props} />
    </Suspense>
  );
}
