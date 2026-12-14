import { CircleAlert, CircleCheck, CircleX, Wrench } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { LocalTime } from "@/components/ui/local-time";
import { Spinner } from "@/components/ui/spinner";
import { publicStatus, type PublicStatus } from "@/lib/platform/status";

export const metadata: Metadata = {
  title: "Status",
  description: "Is Baba working right now? Live status of the app, saving your work and AI work, with notices and 30 days of history.",
};

const STATE_STYLE = {
  operational: { icon: CircleCheck, text: "text-success", bar: "bg-success", label: "Working" },
  degraded: { icon: CircleAlert, text: "text-warning", bar: "bg-warning", label: "Slower or failing more than usual" },
  outage: { icon: CircleX, text: "text-danger", bar: "bg-danger", label: "Not working" },
  maintenance: { icon: Wrench, text: "text-info", bar: "bg-info", label: "Planned maintenance" },
  none: { icon: CircleCheck, text: "text-muted", bar: "bg-border", label: "No data" },
} as const;

const LEVEL_LABEL = { info: "Notice", degraded: "Slower than usual", outage: "Not working", maintenance: "Maintenance" } as const;

function Notices({ title, notices }: { title: string; notices: PublicStatus["open"] }) {
  if (!notices.length) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      <ul className="space-y-3">
        {notices.map((n) => (
          <li key={n.id} className="rounded-card border border-border bg-surface p-4">
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">
              {LEVEL_LABEL[n.level]} · <LocalTime iso={n.startedAt} />
              {n.resolvedAt && (
                <>
                  {" "}
                  · Resolved <LocalTime iso={n.resolvedAt} />
                </>
              )}
            </p>
            <p className="mt-1 font-medium">{n.title}</p>
            {n.body && <p className="mt-1 text-sm whitespace-pre-line text-muted">{n.body}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

async function Content() {
  // Checked on every visit (cached for 30 seconds on the server), never from a build-time copy
  await connection();
  let status: PublicStatus;
  try {
    status = await publicStatus();
  } catch {
    return (
      <p role="alert" className="rounded-card border border-danger/40 bg-danger/5 p-4 text-sm text-danger">
        The status couldn&apos;t be checked just now, which usually means Baba is having problems. Please try again in a few minutes.
      </p>
    );
  }
  const top = STATE_STYLE[status.overall.state];
  const TopIcon = top.icon;
  return (
    <div className="space-y-10">
      <div className={`flex items-start gap-3 rounded-card border border-border bg-surface p-5`} role="status">
        <TopIcon aria-hidden="true" className={`mt-0.5 size-6 shrink-0 ${top.text}`} />
        <div>
          <p className="text-lg font-semibold">{status.overall.label}</p>
          {status.maintenance && <p className="mt-1 text-sm text-muted">{status.maintenance}</p>}
          <p className="mt-1 text-xs text-muted">
            Checked <LocalTime iso={status.checkedAt} />
          </p>
        </div>
      </div>
      <Notices title="Now" notices={status.open} />
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Each part of Baba</h2>
        <ul className="divide-y divide-border rounded-card border border-border bg-surface">
          {status.components.map((c) => {
            const style = STATE_STYLE[c.state];
            const Icon = style.icon;
            return (
              <li key={c.key} className="space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-2 font-medium">
                    <Icon aria-hidden="true" className={`size-4 ${style.text}`} /> {c.name}
                  </p>
                  <p className={`text-sm ${style.text}`}>{c.note}</p>
                </div>
                {c.key !== "app" && (
                  <div>
                    <div className="flex h-8 gap-px" role="img" aria-label={`Last 30 days: ${c.uptime === null ? "no checks yet" : `${c.uptime}% of checks passed`}`}>
                      {c.days.map((d) => (
                        <span key={d.day} title={`${d.day}: ${d.uptime === null ? "no data" : `${d.uptime}%`}`} className={`flex-1 rounded-sm ${STATE_STYLE[d.state].bar}`} />
                      ))}
                    </div>
                    <div className="mt-1 flex justify-between text-xs text-muted">
                      <span>30 days ago</span>
                      <span>{c.uptime === null ? "No checks yet" : `${c.uptime}% of checks passed`}</span>
                      <span>Today</span>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      <Notices title="Past 14 days" notices={status.past} />
      <p className="text-xs text-muted">
        Baba checks itself every 5 minutes. A problem with one connected app (for example Gmail or Shopify) or one website shows inside Baba, not here. For machines: <code>/api/status</code> gives this page as JSON.
      </p>
    </div>
  );
}

/** The public status page: anyone can see whether Baba is working, without signing in. */
export default function StatusPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 md:py-16">
      <h1 className="text-3xl font-bold tracking-tight">Baba status</h1>
      <p className="mt-2 text-muted">Is Baba working right now?</p>
      <div className="mt-8">
        <Suspense
          fallback={
            <div className="flex min-h-40 items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <Content />
        </Suspense>
      </div>
    </div>
  );
}
