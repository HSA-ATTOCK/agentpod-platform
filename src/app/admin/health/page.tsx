import { CircleCheck, CircleAlert } from "lucide-react";
import type { Metadata } from "next";
import { AdminPage } from "@/components/admin/admin-page";
import { ErrorEmailTest } from "@/components/admin/error-email-test";
import { ReleaseStatus } from "@/components/admin/release-status";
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
          <div key={c.name} className={`flex items-start gap-3 rounded-card border p-4 ${c.items?.length ? "border-warning/40 bg-warning/5 sm:col-span-2" : "border-border bg-surface"}`}>
            {c.ok ? <CircleCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" /> : <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning" />}
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{c.name}</p>
              <p className="text-xs text-muted">{c.detail}</p>
              {c.items?.length ? (
                <ul className="mt-2 space-y-1 text-xs text-foreground">
                  {c.items.map((item) => (
                    <li key={item} className="break-words font-mono">
                      {item}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        ))}
      </div>
      <Section title="Live version" description="The version running now, and the updates on its branch that aren't live yet (checked with GitHub every few minutes).">
        <ReleaseStatus />
      </Section>
      <Section title="Error emails" description="Every server error, browser error and failed task is emailed with the details. Send a test to check it arrives.">
        <ErrorEmailTest status={errorAlertsStatus()} />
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
