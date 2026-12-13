import { Card } from "@/components/ui/card";
import { siteVisits } from "@/lib/sites/visits";

const number = (n: number) => n.toLocaleString("en-GB");

/**
 * Visitors in the last 30 days on a website's page: totals, a bar per day, busiest pages and where
 * visitors came from. Counted by Baba itself without cookies (src/lib/sites/visits-core.ts). Server
 * component: the caller has already checked the site belongs to this workspace.
 */
export async function VisitorsCard({ siteId, workspaceId }: { siteId: string; workspaceId: string }) {
  const s = await siteVisits(siteId, workspaceId).catch(() => null);
  if (!s) return null;
  const max = Math.max(1, ...s.daily.map((d) => d.visitors));
  return (
    <Card className="space-y-4 p-4">
      <div>
        <h2 className="text-sm font-semibold">Visitors, last 30 days</h2>
        <p className="text-xs text-muted">Counted by Baba without cookies, so no cookie banner is needed. Robots and Baba&apos;s own checks aren&apos;t counted.</p>
      </div>
      {s.views === 0 ? (
        <p className="text-sm text-muted">No visitors counted yet. Counting starts once the website is published again with this version of Baba.</p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Visitors", number(s.visitors)],
              ["Page views", number(s.views)],
              ["Form messages", number(s.formMessages)],
              ["Messages per 100 visitors", s.conversion === null ? "–" : String(s.conversion)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-card border border-border p-2">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="text-lg font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <div aria-label="Visitors per day" role="img" className="flex h-16 items-end gap-0.5">
            {s.daily.map((d) => (
              <div
                key={d.day}
                title={`${d.day}: ${d.visitors} visitor${d.visitors === 1 ? "" : "s"}, ${d.views} page view${d.views === 1 ? "" : "s"}`}
                className="flex-1 rounded-sm bg-accent/70"
                style={{ height: `${Math.max(d.visitors ? 6 : 2, Math.round((d.visitors / max) * 100))}%`, opacity: d.visitors ? 1 : 0.25 }}
              />
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {[
              ["Busiest pages", s.topPages],
              ["Where visitors came from", s.topSources],
            ].map(([title, list]) => (
              <div key={title as string}>
                <h3 className="mb-1 text-xs font-medium text-muted">{title as string}</h3>
                {(list as typeof s.topPages).length ? (
                  <ul className="space-y-1 text-sm">
                    {(list as typeof s.topPages).map((c) => (
                      <li key={c.key} className="flex justify-between gap-2">
                        <span className="truncate">{c.key}</span>
                        <span className="shrink-0 tabular-nums text-muted">{number(c.views)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted">{title === "Busiest pages" ? "None yet." : "Typed in or from an app (no other website)."}</p>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
