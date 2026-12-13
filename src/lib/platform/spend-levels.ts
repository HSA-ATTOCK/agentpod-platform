/**
 * The spending alert levels: a heads-up at 50% and 80% of a workspace's monthly limit, and a
 * warning at 100% (new tasks then wait). Each level is sent once a month (spend-alerts.ts).
 */
export type SpendLevel = 0 | 50 | 80 | 100;

export function spendAlertLevel(spentCents: number, limitCents: number): SpendLevel {
  if (limitCents <= 0) return 0;
  if (spentCents >= limitCents) return 100;
  if (spentCents >= limitCents * 0.8) return 80;
  if (spentCents >= limitCents * 0.5) return 50;
  return 0;
}

export function spendAlertTitle(level: SpendLevel) {
  if (level >= 100) return "Monthly spending limit reached";
  if (level === 50) return "Half of the monthly limit used";
  return `${level}% of the monthly limit used`;
}
