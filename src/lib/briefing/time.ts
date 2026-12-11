/** Time-zone helpers for the daily briefing (no external libraries). */

export { safeTimeZone } from "@/lib/schedule";

/** The local date (YYYY-MM-DD) and hour (0–23) in a time zone. */
export function localNow(tz: string, at = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/** How far the time zone is ahead of UTC at a moment, in milliseconds. */
function offsetMs(tz: string, at: number) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" })
      .formatToParts(new Date(at))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** Start and end (UTC milliseconds) of a local calendar day. */
export function dayRange(tz: string, date: string) {
  const midnightUtc = Date.parse(`${date}T00:00:00Z`);
  const start = midnightUtc - offsetMs(tz, midnightUtc);
  const nextUtc = midnightUtc + 86_400_000;
  return { start, end: nextUtc - offsetMs(tz, nextUtc) };
}

export function formatTime(tz: string, at: number | string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(at));
}

export function formatDay(tz: string, at = new Date()) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(at);
}

/** Day of the week in a time zone: 0 = Sunday … 6 = Saturday. */
export function localWeekday(tz: string, at = new Date()) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(at);
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(name);
}

/** The hour (local) the weekly digest goes out on Monday. */
export const DIGEST_HOUR = 8;

/**
 * The weekly digest is due on Monday from DIGEST_HOUR (local time) until it's sent that day.
 * Returns that Monday's date (the "week" it's for), or null when not due.
 */
export function digestDueWeek(tz: string, lastSentOn: string | null, at = new Date()) {
  if (localWeekday(tz, at) !== 1) return null;
  const { date, hour } = localNow(tz, at);
  if (hour < DIGEST_HOUR || lastSentOn === date) return null;
  return date;
}

/** The monthly report goes out on the 1st from DIGEST_HOUR; a missed 1st still goes on the 2nd or 3rd. */
const REPORT_LAST_DAY = 3;

/**
 * The monthly report is due from the 1st at DIGEST_HOUR (local time) until the end of the 3rd,
 * unless it's been sent. Returns the first day of the month it's about (the month before), as
 * YYYY-MM-01, or null when not due.
 */
export function reportDueMonth(tz: string, lastMonth: string | null, at = new Date()) {
  const { date, hour } = localNow(tz, at);
  const day = Number(date.slice(8, 10));
  if (day > REPORT_LAST_DAY || (day === 1 && hour < DIGEST_HOUR)) return null;
  const previous = previousMonth(date);
  return lastMonth === previous ? null : previous;
}

/** The first day (YYYY-MM-01) of the month before the one a date (YYYY-MM-DD) is in. */
export function previousMonth(date: string) {
  const [year, month] = date.split("-").map(Number);
  return month === 1 ? `${year - 1}-12-01` : `${year}-${String(month - 1).padStart(2, "0")}-01`;
}

/** Start and end (UTC milliseconds) of a local calendar month, given its first day (YYYY-MM-01). */
export function monthRange(tz: string, month: string) {
  const [year, m] = month.split("-").map(Number);
  const next = m === 12 ? `${year + 1}-01-01` : `${year}-${String(m + 1).padStart(2, "0")}-01`;
  return { start: dayRange(tz, month).start, end: dayRange(tz, next).start };
}

/** "November 2026" for 2026-11-01. */
export function monthLabel(month: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${month.slice(0, 7)}-01T12:00:00Z`));
}
