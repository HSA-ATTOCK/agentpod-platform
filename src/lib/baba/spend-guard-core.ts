/**
 * The spending guard's rule (no database, so unit tests use it directly). A workspace whose AI
 * spending in the last hour reaches its guard is paused for new work until an owner or admin
 * resumes it, or the hour's spending drops. The guard is automatic (five times its usual hour,
 * at least $10), a fixed amount an hour, or off. Tasks count in the hour they started.
 */

/** The automatic guard never trips below this much in an hour. */
export const GUARD_MIN_CENTS = 1000;
/** The automatic guard trips at this many times the workspace's usual hour. */
export const GUARD_FACTOR = 5;

const HOUR = 3_600_000;
const WEEK_HOURS = 7 * 24;

/** null = automatic, 0 = off, more = a fixed limit in dollars an hour. */
export type GuardSetting = number | null;

export type GuardCheck = {
  tripped: boolean;
  lastHourCents: number;
  /** null when the guard is off. */
  limitCents: number | null;
  usualHourCents: number;
};

export function spendGuardCheck(input: {
  tasks: { started_at: string; cost_cents: number | null }[];
  now: number;
  resumedAt: string | null;
  setting: GuardSetting;
}): GuardCheck {
  const hourAgo = input.now - HOUR;
  const resumed = input.resumedAt ? Date.parse(input.resumedAt) : NaN;
  const windowStart = Number.isFinite(resumed) ? Math.max(hourAgo, resumed) : hourAgo;
  const weekAgo = input.now - WEEK_HOURS * HOUR;
  let lastHourCents = 0;
  let before = 0;
  for (const t of input.tasks) {
    const at = Date.parse(t.started_at);
    const cents = t.cost_cents ?? 0;
    if (at >= windowStart) lastHourCents += cents;
    else if (at >= weekAgo && at < hourAgo) before += cents;
  }
  const usualHourCents = Math.round(before / (WEEK_HOURS - 1));
  if (input.setting === 0) return { tripped: false, lastHourCents, limitCents: null, usualHourCents };
  const limitCents = input.setting && input.setting > 0 ? Math.round(input.setting * 100) : Math.max(GUARD_MIN_CENTS, GUARD_FACTOR * usualHourCents);
  return { tripped: lastHourCents >= limitCents, lastHourCents, limitCents, usualHourCents };
}

/** Checks a setting from the Settings page. */
export function parseGuardSetting(value: unknown): { ok: true; value: GuardSetting } | { ok: false; error: string } {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false, error: "Choose Automatic, Off, or an amount an hour." };
  if (value === 0) return { ok: true, value: 0 };
  if (value < 1 || value > 10_000) return { ok: false, error: "Enter an hourly amount between $1 and $10,000." };
  return { ok: true, value: Math.round(value * 100) / 100 };
}

export function guardLabel(setting: GuardSetting) {
  if (setting === null) return "Automatic (5× your usual hour, at least $10)";
  if (setting === 0) return "Off";
  return `$${setting.toFixed(2)} an hour`;
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** What people see when the guard has paused the workspace. */
export function guardMessage(check: GuardCheck) {
  return `Paused by the spending guard: ${money(check.lastHourCents)} spent on AI in the last hour, more than this workspace's guard (${money(check.limitCents ?? 0)} an hour). An owner or admin can press Resume in Settings → AI & spending, or it carries on by itself once the last hour's spending drops.`;
}
