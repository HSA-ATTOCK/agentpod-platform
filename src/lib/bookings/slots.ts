/**
 * Booking times: which start times a booking page offers on a day, in the business's own time zone.
 * Pure maths (no database, no "server-only"), so it's tested directly and used by the pages and tools.
 *
 * A slot is offered when it:
 * - starts on the page's step (every 30 minutes by default) inside one of the day's opening ranges and ends by its close;
 * - isn't on a closed date, too soon (minimum notice) or too far ahead;
 * - doesn't overlap a busy time on the connected calendar, with the gap between bookings around it;
 * - has fewer than `capacity` bookings overlapping it (with the same gap).
 * The overlap rule matches the database's book_slot function exactly, so a time shown as free is
 * the time the database accepts (and never more bookings than capacity, even when two people book at once).
 */

import { localParts, zonedToUtc } from "@/lib/schedule";

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
/** [open, close] as "HH:MM"; close may be "24:00". */
export type Range = [string, string];

export type SlotRules = {
  timeZone: string;
  hours: Partial<Record<Weekday, Range[]>>;
  closedDates: string[];
  minNoticeMinutes: number;
  maxDaysAhead: number;
  bufferMinutes: number;
  stepMinutes: number;
  capacity: number;
};

/** A time span in UTC milliseconds. `id` is the calendar event's id, for busy times. */
export type Span = { start: number; end: number; id?: string };

export type SlotContext = {
  now: number;
  /** Busy times on the connected calendar. */
  busy: Span[];
  /** Confirmed bookings on this page. */
  booked: Span[];
  /** Calendar events Baba made for its own bookings (already counted in `booked`). */
  ownEventIds?: string[];
};

const MIN = 60_000;
const DAY = 86_400_000;

export const minutesOf = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
};

const overlaps = (a: Span, start: number, end: number) => a.start < end && a.end > start;

/** "YYYY-MM-DD" → its weekday (the date itself has no time zone). */
export function weekdayOf(date: string): Weekday {
  const [y, m, d] = date.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** The date `days` after a "YYYY-MM-DD" date. */
export function addDays(date: string, days: number) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The business's local date at a moment. */
export function localDate(ms: number, timeZone: string) {
  const p = localParts(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/**
 * The most bookings at any one moment from `from` to `to`. Each booking keeps its place until its
 * end plus the gap, so back-to-back bookings (one ends as the next starts) never count twice.
 * The bookings migration's book_slot counts the same way.
 */
export function peakBookings(booked: readonly Span[], from: number, to: number, gap: number) {
  const points: [number, number][] = [];
  for (const b of booked) {
    const start = Math.max(b.start, from);
    const end = Math.min(b.end + gap, to);
    if (start < end) points.push([start, 1], [end, -1]);
  }
  // At the same moment, a booking ending frees its place before the next one takes it
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let peak = 0;
  for (const [, change] of points) {
    now += change;
    peak = Math.max(peak, now);
  }
  return peak;
}

/** Whether a slot is free of calendar busy times and has room left. */
function isFree(rules: SlotRules, start: number, end: number, ctx: SlotContext) {
  const gap = rules.bufferMinutes * MIN;
  const own = new Set(ctx.ownEventIds ?? []);
  if (ctx.busy.some((b) => !(b.id && own.has(b.id)) && overlaps(b, start - gap, end + gap))) return false;
  return peakBookings(ctx.booked, start, end + gap, gap) < rules.capacity;
}

/** The start times offered on a local date for a service of `minutes`, earliest first. */
export function daySlots(rules: SlotRules, minutes: number, date: string, ctx: SlotContext): Span[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || rules.closedDates.includes(date)) return [];
  const ranges = rules.hours[weekdayOf(date)] ?? [];
  const [y, m, d] = date.split("-").map(Number);
  const earliest = ctx.now + rules.minNoticeMinutes * MIN;
  const latest = ctx.now + rules.maxDaysAhead * DAY;
  const step = Math.max(5, rules.stepMinutes);
  const seen = new Set<number>();
  const out: Span[] = [];
  for (const [open, close] of ranges) {
    const from = minutesOf(open);
    const to = minutesOf(close);
    if (!(from < to)) continue;
    for (let t = from; t + minutes <= to; t += step) {
      const start = zonedToUtc(y, m, d, Math.floor(t / 60), t % 60, rules.timeZone);
      // A time that doesn't exist that day (the hour skipped when clocks go forward)
      const p = localParts(start, rules.timeZone);
      if (p.year !== y || p.month !== m || p.day !== d || p.hour * 60 + p.minute !== t) continue;
      const end = start + minutes * MIN;
      if (seen.has(start) || start < earliest || start > latest) continue;
      seen.add(start);
      if (isFree(rules, start, end, ctx)) out.push({ start, end });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The slot starting at `start` if the page would offer it right now, otherwise null. */
export function findSlot(rules: SlotRules, minutes: number, start: number, ctx: SlotContext): Span | null {
  if (!Number.isFinite(start)) return null;
  return daySlots(rules, minutes, localDate(start, rules.timeZone), ctx).find((s) => s.start === start) ?? null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_NAMES: Record<Weekday, string> = { sun: "Sun", mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat" };

/** "Mon 11 Jan" */
export function dayLabel(date: string) {
  const [, m, d] = date.split("-").map(Number);
  return `${DAY_NAMES[weekdayOf(date)]} ${d} ${MONTHS[m - 1]}`;
}

/** "13:30", or "1:30 pm" on a 12-hour clock. */
export function timeLabel(ms: number, timeZone: string, clock: "12h" | "24h" = "24h") {
  const p = localParts(ms, timeZone);
  const mm = String(p.minute).padStart(2, "0");
  if (clock === "24h") return `${String(p.hour).padStart(2, "0")}:${mm}`;
  const h = p.hour % 12 || 12;
  return `${h}:${mm} ${p.hour < 12 ? "am" : "pm"}`;
}
