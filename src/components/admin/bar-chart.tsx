import { cn } from "@/lib/utils";

export type BarSeries = { key: string; label: string; className: string };

/**
 * A small bar chart for the admin pages (plain HTML, works without JavaScript).
 * One bar per day; with several series the bars are stacked. A table with the same numbers is
 * included for screen readers.
 */
export function BarChart<T extends { day: string }>({
  title,
  rows,
  series,
  total,
}: {
  title: string;
  rows: T[];
  series: BarSeries[];
  /** The number shown next to the title. */
  total?: string;
}) {
  const value = (row: T, key: string) => Number((row as Record<string, unknown>)[key]) || 0;
  const max = Math.max(1, ...rows.map((row) => series.reduce((sum, s) => sum + value(row, s.key), 0)));
  const label = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

  return (
    <figure className="rounded-card border border-border bg-surface p-4">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold text-foreground">{title}</span>
        {total && <span className="text-xs text-muted">{total}</span>}
      </figcaption>
      {series.length > 1 && (
        <div aria-hidden="true" className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted">
          {series.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5">
              <span className={cn("size-2.5 rounded-sm", s.className)} />
              {s.label}
            </span>
          ))}
        </div>
      )}
      <div aria-hidden="true" className="mt-3 flex h-32 items-end gap-px">
        {rows.map((row) => {
          const parts = series.map((s) => ({ ...s, n: value(row, s.key) }));
          const sum = parts.reduce((a, p) => a + p.n, 0);
          return (
            <div
              key={row.day}
              title={`${label(row.day)}: ${parts.map((p) => `${p.n} ${p.label.toLowerCase()}`).join(", ")}`}
              className="flex h-full min-w-0 flex-1 flex-col-reverse rounded-t-sm hover:bg-surface-raised"
            >
              {parts.map((p) =>
                p.n > 0 ? <div key={p.key} className={cn("w-full first:rounded-b-none last:rounded-t-sm", p.className)} style={{ height: `${(p.n / max) * 100}%` }} /> : null,
              )}
              {sum === 0 && <div className="h-px w-full bg-border" />}
            </div>
          );
        })}
      </div>
      {rows.length > 0 && (
        <div aria-hidden="true" className="mt-1.5 flex justify-between text-[10px] text-subtle">
          <span>{label(rows[0].day)}</span>
          <span>{label(rows[rows.length - 1].day)}</span>
        </div>
      )}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            {series.map((s) => (
              <th key={s.key} scope="col">
                {s.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.day}>
              <th scope="row">{label(row.day)}</th>
              {series.map((s) => (
                <td key={s.key}>{value(row, s.key)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
