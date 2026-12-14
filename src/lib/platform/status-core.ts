/**
 * The public status page (/status), the parts that don't need the database (so unit tests use them
 * directly): how each part of Baba is doing, the overall line at the top, and the 30-day history.
 */

export type ComponentState = "operational" | "degraded" | "outage";
export type OverallState = ComponentState | "maintenance";
export const NOTICE_LEVELS = ["info", "degraded", "outage", "maintenance"] as const;
export type NoticeLevel = (typeof NOTICE_LEVELS)[number];
export const isNoticeLevel = (value: unknown): value is NoticeLevel => typeof value === "string" && (NOTICE_LEVELS as readonly string[]).includes(value);

const RANK: Record<ComponentState, number> = { operational: 0, degraded: 1, outage: 2 };
const worst = (a: ComponentState, b: ComponentState) => (RANK[b] > RANK[a] ? b : a);

/** At least this many finished tasks before AI work is judged. */
const MIN_TASKS = 5;

/** AI work from the outcome of the platform's recent tasks ("cancelled" is a person pressing Stop, not a failure). */
export function aiState(statuses: string[]): { state: ComponentState; note: string } {
  const finished = statuses.filter((s) => s === "succeeded" || s === "failed");
  if (finished.length < MIN_TASKS) return { state: "operational", note: "Working normally" };
  const failed = finished.filter((s) => s === "failed").length / finished.length;
  if (failed >= 0.9) return { state: "outage", note: "Most AI work is failing right now" };
  if (failed > 0.5) return { state: "degraded", note: "More AI work than usual is failing" };
  return { state: "operational", note: "Working normally" };
}

const LABELS: Record<OverallState, string> = {
  operational: "All systems working",
  degraded: "Some things are slower or failing more than usual",
  outage: "Baba is having problems",
  maintenance: "Down for planned maintenance",
};

/** The line at the top: maintenance first, then the worst of the parts and of the open notices. */
export function overallStatus(components: { name: string; state: ComponentState }[], openNotices: { level: NoticeLevel }[], maintenance: string | null): { state: OverallState; label: string } {
  if (maintenance !== null) return { state: "maintenance", label: LABELS.maintenance };
  let state: ComponentState = "operational";
  for (const c of components) state = worst(state, c.state);
  for (const n of openNotices) if (n.level === "degraded" || n.level === "outage") state = worst(state, n.level);
  return { state, label: LABELS[state] };
}

export type StatusDay = { day: string; checks: number; failures: number };

/** Share of checks that passed, to one decimal; null with no checks. */
export function uptimePercent(days: Pick<StatusDay, "checks" | "failures">[]) {
  const checks = days.reduce((n, d) => n + d.checks, 0);
  if (!checks) return null;
  const failures = days.reduce((n, d) => n + d.failures, 0);
  return Math.floor(((checks - failures) / checks) * 1000) / 10;
}

const DAY = 86_400_000;

/** One bar a day for `count` days ending on `today` (YYYY-MM-DD), oldest first. */
export function dayBars(days: StatusDay[], today: string, count = 30): { day: string; state: ComponentState | "none"; uptime: number | null }[] {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const end = Date.parse(`${today}T00:00:00Z`);
  const bars = [];
  for (let i = count - 1; i >= 0; i--) {
    const day = new Date(end - i * DAY).toISOString().slice(0, 10);
    const d = byDay.get(day);
    if (!d || !d.checks) {
      bars.push({ day, state: "none" as const, uptime: null });
      continue;
    }
    const share = d.failures / d.checks;
    bars.push({ day, state: share > 0.5 ? ("outage" as const) : share > 0 ? ("degraded" as const) : ("operational" as const), uptime: uptimePercent([d]) });
  }
  return bars;
}
