/**
 * Quiet hours: a daily window (in the person's own time zone) when Baba doesn't buzz their
 * phone or computer. Emails still follow the person's email choices. Optionally, approvals
 * (Baba waiting for an OK) still come through.
 */

export type QuietHours = {
  enabled: boolean;
  /** "22:00" (24-hour, local time) */
  from: string;
  /** "07:00"; earlier than `from` means the window runs past midnight */
  to: string;
  /** Approvals still notify during quiet hours. */
  allowUrgent: boolean;
};

export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: false, from: "22:00", to: "07:00", allowUrgent: true };

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after midnight for "HH:MM", or null. */
export function toMinutes(value: string) {
  const match = TIME.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Reads a stored value (anything) into valid quiet hours, or null if it isn't usable. */
export function parseQuietHours(value: unknown): QuietHours | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.from !== "string" || typeof v.to !== "string" || toMinutes(v.from) === null || toMinutes(v.to) === null) return null;
  return { enabled: v.enabled === true, from: v.from, to: v.to, allowUrgent: v.allowUrgent !== false };
}

/** The local time of day in a time zone, in minutes after midnight (UTC if the zone is unknown). */
export function localMinutes(timeZone: string, at: Date = new Date()) {
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    zone = "UTC";
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return (Number(parts.hour) % 24) * 60 + Number(parts.minute);
}

/** True while the quiet window is on at this moment. The window includes `from` and ends just before `to`. */
export function inQuietHours(quiet: QuietHours | null, timeZone: string, at: Date = new Date()) {
  if (!quiet?.enabled) return false;
  const from = toMinutes(quiet.from);
  const to = toMinutes(quiet.to);
  if (from === null || to === null || from === to) return false;
  const now = localMinutes(timeZone, at);
  // 09:00–17:00 is a plain range; 22:00–07:00 runs past midnight
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/** Whether a notification should be held back now. Urgent ones (approvals) pass if the person allows it. */
export function holdForQuietHours(quiet: QuietHours | null, timeZone: string, urgent: boolean, at: Date = new Date()) {
  if (!inQuietHours(quiet, timeZone, at)) return false;
  return !(urgent && quiet?.allowUrgent);
}
