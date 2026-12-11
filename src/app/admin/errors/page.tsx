import { Bug } from "lucide-react";
import type { Metadata } from "next";
import { AdminPage } from "@/components/admin/admin-page";
import { ErrorActions, ResolveOlderButton } from "@/components/admin/error-actions";
import { LinkTabs } from "@/components/admin/link-tabs";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import { listErrors, type ErrorFilter } from "@/lib/insights/admin";
import { errorVersion, knownVersion, olderVersionFingerprints } from "@/lib/insights/versions";
import { requirePlatformAdmin } from "@/lib/platform/admin";

export const metadata: Metadata = { title: "Errors" };

const SOURCE: Record<string, string> = { server: "Server", browser: "Browser", "baba-task": "Baba task" };
const FILTERS: { value: ErrorFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

async function Content({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const [ctx, params] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const filter: ErrorFilter = FILTERS.some((f) => f.value === params.show) ? (params.show as ErrorFilter) : "open";
  const { rows, missing } = await listErrors(ctx, filter);
  const running = process.env.BABA_VERSION;
  const older = filter === "open" ? olderVersionFingerprints(rows, running).length : 0;

  return (
    <div className="space-y-4">
      <LinkTabs label="Show" value={filter} options={FILTERS.map((f) => ({ ...f, href: `${routes.admin}/errors?show=${f.value}` }))} />
      {missing ? (
        <Alert variant="warning">
          The Errors page needs its database table: run supabase/migrations/20261208140000_insights.sql in the Supabase SQL editor. Error
          emails work without it.
        </Alert>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Bug}
          title={filter === "open" ? "No open errors" : "Nothing here"}
          description="Errors from the server, people's browsers and Baba tasks (failed tasks, and failed steps inside tasks that carried on) show up here, grouped by kind. Recording starts once the app runs in production."
        />
      ) : (
        <>
        {older > 0 && knownVersion(running) && <ResolveOlderButton count={older} version={running} />}
        <ul className="space-y-3">
          {rows.map((row) => (
            <li key={row.fingerprint} className="rounded-card border border-border bg-surface p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                {/* At least 16rem wide, so on phones the buttons move below the message instead of squeezing it */}
                <div className="min-w-0 flex-1 basis-64 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={row.source === "browser" ? "info" : row.source === "baba-task" ? "warning" : "danger"}>{SOURCE[row.source] ?? row.source}</Badge>
                    <Badge tone="neutral">{row.count === 1 ? "Once" : `${row.count} times`}</Badge>
                    {row.resolved_at && <Badge tone="success">Resolved</Badge>}
                    {/* What failed in a task ("A tool failed: web_fetch", "Task failed") */}
                    {row.source === "baba-task" && row.last_details?.["Error type"] && (
                      <span className="text-xs font-medium text-muted">{String(row.last_details["Error type"])}</span>
                    )}
                  </div>
                  <p className="wrap-anywhere text-sm font-medium text-foreground">{row.message}</p>
                  <p className="text-xs text-muted">
                    {row.location && <span className="wrap-anywhere font-mono">{row.location} · </span>}
                    {errorVersion(row.last_details) && <span className="font-mono">version {errorVersion(row.last_details)!.slice(0, 7)} · </span>}
                    Last <LocalTime iso={row.last_seen} format="relative" /> · first <LocalTime iso={row.first_seen} />
                  </p>
                </div>
                <ErrorActions fingerprint={row.fingerprint} resolved={Boolean(row.resolved_at)} />
              </div>
              <details className="mt-3">
                <summary className="cursor-pointer text-xs font-medium text-accent">Latest details</summary>
                <dl className="mt-2 grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[10rem_minmax(0,1fr)]">
                  {Object.entries(row.last_details ?? {})
                    .filter(([key]) => key !== "Stack")
                    .map(([key, value]) => (
                      <div key={key} className="contents">
                        <dt className="text-subtle">{key}</dt>
                        <dd className="wrap-anywhere text-foreground">
                          {/* The chat or page it happened on opens in a new tab */}
                          {key === "Full address" && /^https?:\/\//.test(String(value)) ? (
                            <a href={String(value)} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                              {String(value)}
                            </a>
                          ) : (
                            String(value)
                          )}
                        </dd>
                      </div>
                    ))}
                </dl>
                {row.last_details?.Stack && (
                  <pre className="mt-2 max-h-72 overflow-auto rounded-control border border-border bg-background p-3 text-[11px] leading-relaxed text-muted">
                    {row.last_details.Stack}
                  </pre>
                )}
              </details>
            </li>
          ))}
        </ul>
        </>
      )}
    </div>
  );
}

export default function ErrorsPage(props: { searchParams: Promise<{ show?: string }> }) {
  return (
    <AdminPage
      title="Errors"
      description="Every error Baba reports, grouped by kind, with how often it happened. Marking one resolved hides it until it happens again."
    >
      <Content searchParams={props.searchParams} />
    </AdminPage>
  );
}
