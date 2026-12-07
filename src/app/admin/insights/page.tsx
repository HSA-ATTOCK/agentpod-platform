import type { Metadata } from "next";
import { AdminPage } from "@/components/admin/admin-page";
import { AdminTable, Section, Stat, Td } from "@/components/admin/admin-table";
import { BarChart } from "@/components/admin/bar-chart";
import { LinkTabs } from "@/components/admin/link-tabs";
import { Alert } from "@/components/ui/alert";
import { routes } from "@/config/routes";
import { getInsights, INSIGHT_RANGES, parseDays } from "@/lib/insights/admin";
import { requirePlatformAdmin } from "@/lib/platform/admin";

export const metadata: Metadata = { title: "Insights" };

const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "–");
const EVENT_LABELS: Record<string, string> = { app_installed: "Installed the app", app_opened: "Opened Baba (visits)" };

async function Content({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const [ctx, params] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const days = parseDays(params.days);
  const { data, missing, error } = await getInsights(ctx, days);

  const tabs = (
    <LinkTabs
      label="Time range"
      value={String(days)}
      options={INSIGHT_RANGES.map((d) => ({ value: String(d), label: `Last ${d} days`, href: `${routes.admin}/insights?days=${d}` }))}
    />
  );

  if (!data) {
    return (
      <div className="space-y-4">
        {tabs}
        <Alert variant="warning">
          {missing
            ? "Insights needs its database tables: run supabase/migrations/20261208140000_insights.sql in the Supabase SQL editor, then reload."
            : `Couldn't load the numbers: ${error ?? "unknown error"}.`}
        </Alert>
      </div>
    );
  }

  const tasks = data.daily.reduce((s, d) => s + d.tasks, 0);
  const succeeded = data.daily.reduce((s, d) => s + d.succeeded, 0);
  const failed = data.daily.reduce((s, d) => s + d.failed, 0);
  const signups = data.daily.reduce((s, d) => s + d.signups, 0);
  const f = data.funnel;
  const featureMax = Math.max(1, ...data.features.map((x) => x.n));

  return (
    <div className="space-y-8">
      {tabs}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Active today" value={data.active_today} hint={`${data.active_last_7} in the last 7 days`} />
        <Stat label={`Active people (${days} days)`} value={data.active_users} hint="Opened Baba or ran a task" />
        <Stat label="New sign-ups" value={signups} />
        <Stat label="Task success rate" value={percent(succeeded, succeeded + failed)} hint={`${tasks} tasks, ${failed} failed`} />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <BarChart title="Active people per day" rows={data.daily} series={[{ key: "active", label: "Active", className: "bg-accent" }]} total={`${data.active_users} different people`} />
        <BarChart
          title="Tasks per day"
          rows={data.daily}
          total={`${tasks} tasks`}
          series={[
            { key: "succeeded", label: "Succeeded", className: "bg-success" },
            { key: "failed", label: "Failed", className: "bg-danger" },
          ]}
        />
        <BarChart title="New sign-ups per day" rows={data.daily} series={[{ key: "signups", label: "Sign-ups", className: "bg-info" }]} total={`${signups} sign-ups`} />
      </div>

      <Section title="New people: how far they get" description={`Of the people who signed up in the last ${days} days.`}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label="Signed up" value={f.signed_up} />
          <Stat label="Ran a first task" value={f.first_task} hint={`${percent(f.first_task, f.signed_up)} of sign-ups`} />
          <Stat label="Came back another day" value={f.came_back} hint={`${percent(f.came_back, f.signed_up)} of sign-ups`} />
        </div>
      </Section>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="What people use" description={`Counted from what was created in the last ${days} days.`}>
          <ul className="space-y-2 rounded-card border border-border bg-surface p-4">
            {data.features.map((feature) => (
              <li key={feature.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm">
                <span className="truncate text-foreground">{feature.label}</span>
                <span className="text-right font-medium tabular-nums text-foreground">{feature.n}</span>
                <span aria-hidden="true" className="col-span-2 h-1.5 overflow-hidden rounded-full bg-surface-raised">
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${(feature.n / featureMax) * 100}%` }} />
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Most visited pages" description="Page patterns only (no ids or search text).">
          <AdminTable head={["Page", "Views", "People"]} empty={data.pages.length ? undefined : "No page views recorded yet."}>
            {data.pages.map((p) => (
              <tr key={p.page}>
                <Td className="font-mono text-xs">{p.page}</Td>
                <Td>{p.views}</Td>
                <Td>{p.people}</Td>
              </tr>
            ))}
          </AdminTable>
        </Section>

        <Section title="Phones and the installed app">
          <div className="grid gap-3 sm:grid-cols-2">
            <Stat label="Used Baba on a phone or tablet" value={data.app_usage.phone_users} hint={`${percent(data.app_usage.phone_users, data.app_usage.tracked_users)} of people`} />
            <Stat label="Used the installed app" value={data.app_usage.installed_app_users} hint={`${percent(data.app_usage.installed_app_users, data.app_usage.tracked_users)} of people`} />
          </div>
          {data.events.length > 0 && (
            <AdminTable head={["Event", "Times", "People"]}>
              {data.events.map((e) => (
                <tr key={e.name}>
                  <Td>{EVENT_LABELS[e.name] ?? e.name}</Td>
                  <Td>{e.n}</Td>
                  <Td>{e.people}</Td>
                </tr>
              ))}
            </AdminTable>
          )}
        </Section>
      </div>

      <p className="text-xs text-subtle">
        Page views are stored in Baba&apos;s own database for 180 days (no third-party analytics, no cookies) and aren&apos;t counted for
        browsers that ask not to be tracked. Times are UTC.
      </p>
    </div>
  );
}

export default function InsightsPage(props: { searchParams: Promise<{ days?: string }> }) {
  return (
    <AdminPage title="Insights" description="How many people use Baba, what they use, and where new people drop off.">
      <Content searchParams={props.searchParams} />
    </AdminPage>
  );
}
