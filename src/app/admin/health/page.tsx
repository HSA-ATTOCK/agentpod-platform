import { CircleCheck, CircleAlert } from "lucide-react";
import type { Metadata } from "next";
import { AdminPage } from "@/components/admin/admin-page";
import { ErrorEmailTest } from "@/components/admin/error-email-test";
import { ReleaseStatus } from "@/components/admin/release-status";
import { SelfTest } from "@/components/admin/self-test";
import { StuckChats } from "@/components/admin/stuck-chats";
import { WeeklyReport } from "@/components/admin/weekly-report";
import { StatusNotices } from "@/components/admin/status-notices";
import { BackupCheck } from "@/components/admin/backup-check";
import { AdminTable, Section, Td } from "@/components/admin/admin-table";
import { LocalTime } from "@/components/ui/local-time";
import { requirePlatformAdmin } from "@/lib/platform/admin";
import { healthChecks, listFailedTasks } from "@/lib/platform/admin-data";
import { errorAlertsStatus } from "@/lib/monitoring/report-error";

export const metadata: Metadata = { title: "System health" };

async function Content() {
  const ctx = await requirePlatformAdmin();
  const [checks, failed] = await Promise.all([healthChecks(ctx), listFailedTasks(ctx)]);
  return (
    <div className="space-y-8">
      <div className="grid gap-3 sm:grid-cols-2">
        {checks.map((c) => (
          <div key={c.name} className="flex items-start gap-3 rounded-card border border-border bg-surface p-4">
            {c.ok ? <CircleCheck aria-hidden="true" className="mt-0.5 size-5 text-success" /> : <CircleAlert aria-hidden="true" className="mt-0.5 size-5 text-warning" />}
            <div>
              <p className="text-sm font-medium text-foreground">{c.name}</p>
              <p className="text-xs text-muted">{c.detail}</p>
            </div>
          </div>
        ))}
      </div>
      <Section title="Self-test" description="Real checks of everything Baba depends on, after a deploy or when something seems off.">
        <SelfTest />
      </Section>
      <Section title="Stuck chats" description="Chats shown as paused or working while Claude says otherwise, with a Fix button for each.">
        <StuckChats />
      </Section>
      <Section title="Live version" description="The version running now, and the updates on its branch that aren't live yet (checked with GitHub every few minutes).">
        <ReleaseStatus />
      </Section>
      <Section title="Errors" description="Every server error, browser error and failed task is saved in Admin → Errors with the details (no emails). Send a test to check it shows up.">
        <ErrorEmailTest status={errorAlertsStatus()} />
      </Section>
      <Section title="Backups" description="One click to check the backups are there and nothing was lost, and a note each time a restore was tested.">
        <BackupCheck />
      </Section>
      <Section title="Status page" description="The public page at /status: live checks, 30 days of history and your notices.">
        <StatusNotices />
      </Section>
      <Section title="Weekly admin report" description="Instead of an email per error: one summary every Monday.">
        <WeeklyReport />
      </Section>
      <Section title="Recent failed executions">
        <AdminTable head={["When", "Request", "Error"]} empty={failed.length ? undefined : "No failed tasks. 🎉"}>
          {failed.map((t) => (
            <tr key={t.id}>
              <Td className="whitespace-nowrap text-xs">
                <LocalTime iso={t.started_at} />
              </Td>
              <Td className="max-w-xs truncate text-xs">{t.request}</Td>
              <Td className="max-w-sm text-xs text-danger">{t.error ?? "—"}</Td>
            </tr>
          ))}
        </AdminTable>
      </Section>
    </div>
  );
}

export default function HealthPage() {
  return (
    <AdminPage title="System health" description="Live checks of the services Baba depends on. Secret values are never shown.">
      <Content />
    </AdminPage>
  );
}
