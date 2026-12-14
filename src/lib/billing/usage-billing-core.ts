/**
 * Usage billing (pay as you go through Stripe): the sums, kept apart from the database and Stripe
 * so they can be tested on their own. 1 unit on the Stripe meter = 1 cent charged.
 */

/** How long after a billing period ends Baba still sends its last usage (Stripe keeps the invoice open about an hour). */
export const USAGE_GRACE_MS = 50 * 60_000;

/**
 * What a workspace is charged for a period: its AI cost above what the plan includes, plus the
 * plan's margin, rounded down to whole cents (never up).
 */
export function usageChargeCents(input: { costCents: number; markupPercent: number; includedCents: number }) {
  const cost = Number.isFinite(input.costCents) ? input.costCents : 0;
  const included = Number.isFinite(input.includedCents) ? Math.max(0, input.includedCents) : 0;
  const markup = Number.isFinite(input.markupPercent) ? Math.max(0, input.markupPercent) : 0;
  const above = Math.max(0, cost - included);
  // Tiny rounding errors (0.1 + 0.2) mustn't lose a cent
  return Math.floor((above * (100 + markup)) / 100 + 1e-9);
}

export type UsageReport = { fromCents: number; toCents: number; deltaCents: number; identifier: string };

/**
 * The next amount to send to Stripe for a period, or null when nothing new is due. Only the
 * increase since the last report is sent. The id depends only on the workspace, the period and
 * where this step starts, so a repeat (a retry, or two servers at once) is counted once by Stripe.
 */
export function nextUsageReport(input: { workspaceId: string; periodStart: string; targetCents: number; reportedCents: number }): UsageReport | null {
  const delta = Math.floor(input.targetCents) - Math.floor(input.reportedCents);
  if (!(delta >= 1)) return null;
  const startSeconds = Math.floor(Date.parse(input.periodStart) / 1000);
  return {
    fromCents: Math.floor(input.reportedCents),
    toCents: Math.floor(input.targetCents),
    deltaCents: delta,
    identifier: `baba-usage-${input.workspaceId}-${startSeconds}-${Math.floor(input.reportedCents)}`,
  };
}

export type UsagePeriod = { start: string; end: string; timestamp: number };
type Span = { start: string; end: string };

/**
 * The billing periods to report usage for: the current one (stamped now), and the one before it
 * while Stripe still accepts usage for it (stamped one second before it ended).
 */
export function usagePeriods(current: Span | null, previous: Span | null, now: Date): UsagePeriod[] {
  if (!current) return [];
  const iso = (s: string) => new Date(s).toISOString();
  const out: UsagePeriod[] = [];
  const nowMs = now.getTime();
  if (previous && iso(previous.start) !== iso(current.start)) {
    const end = Date.parse(previous.end);
    if (end <= nowMs && nowMs - end < USAGE_GRACE_MS) out.push({ start: iso(previous.start), end: iso(previous.end), timestamp: Math.floor(end / 1000) - 1 });
  }
  out.push({ start: iso(current.start), end: iso(current.end), timestamp: Math.floor(Math.min(nowMs, Date.parse(current.end) - 1000) / 1000) });
  return out;
}
