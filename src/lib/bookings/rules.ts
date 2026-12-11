/**
 * Booking page settings: checked from what Baba sends (bookings_setup) and described in plain words for
 * the approval card, the tool replies and the Websites page. Pure (no database), tested directly.
 */

import { WEEKDAYS, dayLabel, minutesOf, type Range, type SlotRules, type Weekday } from "./slots";

export type BookingService = { id: string; name: string; minutes: number; price: string | null; description: string | null };

export type BookingSettings = SlotRules & {
  enabled: boolean;
  services: BookingService[];
  clock: "12h" | "24h";
  calendarProvider: "google" | "microsoft" | null;
  /** Which connected account (Google email or Microsoft label); empty means the default one. */
  calendarAccount: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  confirmationNote: string | null;
};

type Input = Record<string, unknown>;

const DAY_ORDER: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY_TITLE: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const FULL_DAY: Record<string, Weekday> = { monday: "mon", tuesday: "tue", wednesday: "wed", thursday: "thu", friday: "fri", saturday: "sat", sunday: "sun" };
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;

/** "9am", "9:30 pm", "09:00", "24:00" → "HH:MM", or null. */
function clockTime(raw: string): string | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(raw.trim());
  if (!m || (!m[2] && !m[3])) return null; // "9" alone is ambiguous
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? "0");
  const half = m[3]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "pm" ? 12 : 0);
  }
  if (minute > 59 || hour > 24 || (hour === 24 && minute !== 0)) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** "09:00-12:00, 13:00-17:30" → ranges, or a message saying what's wrong. "closed" or "" → no ranges. */
export function parseHours(text: string): Range[] | string {
  const value = text.trim();
  if (!value || /^closed$/i.test(value)) return [];
  const ranges: Range[] = [];
  for (const part of value.split(",")) {
    const pieces = part.split(/\s*[-–]\s*/);
    const open = pieces.length === 2 ? clockTime(pieces[0]) : null;
    const close = pieces.length === 2 ? clockTime(pieces[1]) : null;
    if (!open || !close) return `"${part.trim()}" isn't a time range like 09:00-17:00.`;
    if (minutesOf(open) >= minutesOf(close)) return `"${part.trim()}" closes before it opens.`;
    ranges.push([open, close]);
  }
  if (ranges.length > 3) return "At most 3 time ranges a day.";
  ranges.sort((a, b) => minutesOf(a[0]) - minutesOf(b[0]));
  for (let i = 1; i < ranges.length; i++) {
    if (minutesOf(ranges[i][0]) < minutesOf(ranges[i - 1][1])) return `${ranges[i - 1].join("-")} and ${ranges[i].join("-")} overlap.`;
  }
  return ranges;
}

function validTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return /\//.test(tz) || tz === "UTC";
  } catch {
    return false;
  }
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

const text = (v: unknown) => (typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v).trim());
const has = (input: Input, key: string) => input[key] !== undefined && input[key] !== null;

function number(input: Input, key: string, min: number, max: number, message: string): number | string | undefined {
  if (!has(input, key)) return undefined;
  const n = Number(input[key]);
  if (!Number.isFinite(n) || n < min || n > max) return message;
  return n;
}

/** A short id from a name with no Latin letters (the same name always gives the same id). */
function nameId(name: string) {
  let h = 0x811c9dc5;
  for (const ch of name) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `service-${h.toString(36)}`;
}

/**
 * Each service's id is what the website's "Book" links use (?service=<id>), so it shouldn't change:
 * made from the name, or kept from the current page when the service is renamed with its id.
 */
function parseServices(value: unknown, current: readonly BookingService[]): BookingService[] | string {
  if (!Array.isArray(value) || value.length === 0) return "Add at least one service (a name and how many minutes it takes).";
  if (value.length > 20) return "At most 20 services.";
  const out: BookingService[] = [];
  for (const [i, raw] of value.entries()) {
    const item = (raw ?? {}) as Input;
    const name = text(item.name).replace(/\s+/g, " ");
    if (!name || name.length > 80) return `Service ${i + 1} needs a name (up to 80 characters).`;
    const minutes = Number(item.minutes);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 480) return `"${name}" needs a length between 5 and 480 minutes.`;
    const price = text(item.price).slice(0, 40) || null;
    const description = text(item.description).slice(0, 200) || null;
    const keep = typeof item.id === "string" && current.some((s) => s.id === item.id) ? item.id : "";
    const id = keep || slug(name) || nameId(name);
    if (out.some((s) => s.id === id)) return `"${name}" is listed twice.`;
    out.push({ id, name, minutes, price, description });
  }
  return out;
}

function parseWeek(value: unknown): BookingSettings["hours"] | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return 'Give opening hours per day, like {"mon": "09:00-17:00", "sat": "closed"}.';
  const hours: BookingSettings["hours"] = {};
  for (const [key, raw] of Object.entries(value as Input)) {
    const k = key.trim().toLowerCase();
    const day = (WEEKDAYS as readonly string[]).includes(k) ? (k as Weekday) : FULL_DAY[k];
    if (!day) return `"${key}" isn't a day of the week (use mon, tue, wed, thu, fri, sat, sun).`;
    const ranges = parseHours(Array.isArray(raw) ? raw.map(text).join(", ") : text(raw));
    if (typeof ranges === "string") return `${DAY_TITLE[day]}: ${ranges}`;
    if (ranges.length) hours[day] = ranges;
  }
  if (Object.keys(hours).length === 0) return "Add some opening hours: every day is closed.";
  return hours;
}

/**
 * Checks bookings_setup's input. For a new page, time_zone, services and hours are needed; for an existing
 * one, anything not mentioned stays as it was (hours given replace the whole week).
 */
export function parseBookingSetup(input: Input, current: BookingSettings | null): { settings: BookingSettings } | { error: string } {
  const fail = (error: string) => ({ error });

  let timeZone = current?.timeZone ?? "";
  if (has(input, "time_zone") || !current) {
    timeZone = text(input.time_zone);
    if (!timeZone || !validTimeZone(timeZone)) return fail(`Give the business's time zone as a name like "Europe/London" or "America/New_York"${timeZone ? ` ("${timeZone}" isn't one)` : ""}.`);
  }

  let services = current?.services ?? [];
  if (has(input, "services") || !current) {
    const parsed = parseServices(input.services, current?.services ?? []);
    if (typeof parsed === "string") return fail(parsed);
    services = parsed;
  }

  let hours = current?.hours ?? {};
  if (has(input, "hours") || !current) {
    const parsed = parseWeek(input.hours);
    if (typeof parsed === "string") return fail(parsed);
    hours = parsed;
  }

  let closedDates = current?.closedDates ?? [];
  if (has(input, "closed_dates")) {
    if (!Array.isArray(input.closed_dates) || input.closed_dates.length > 100) return fail("closed_dates is a list of up to 100 dates.");
    const dates = input.closed_dates.map(text);
    const bad = dates.find((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d);
    if (bad !== undefined) return fail(`"${bad}" isn't a date written as YYYY-MM-DD.`);
    closedDates = [...new Set(dates)].sort();
  }

  const notice = number(input, "min_notice_hours", 0, 720, "min_notice_hours must be between 0 and 720.");
  const ahead = number(input, "max_days_ahead", 1, 365, "max_days_ahead must be between 1 and 365.");
  const buffer = number(input, "buffer_minutes", 0, 240, "buffer_minutes must be between 0 and 240.");
  const step = number(input, "step_minutes", 5, 120, "Start times can be every 5 to 120 minutes, in steps of 5.");
  const capacity = number(input, "capacity", 1, 50, "How many customers at the same time must be between 1 and 50.");
  for (const v of [notice, ahead, buffer, step, capacity]) if (typeof v === "string") return fail(v);
  if (typeof step === "number" && step % 5 !== 0) return fail("Start times can be every 5 to 120 minutes, in steps of 5.");
  if (typeof capacity === "number" && !Number.isInteger(capacity)) return fail("How many customers at the same time must be between 1 and 50.");

  let calendarProvider = current?.calendarProvider ?? null;
  let calendarAccount = current?.calendarAccount ?? null;
  if (has(input, "calendar")) {
    const c = text(input.calendar).toLowerCase();
    if (!["google", "microsoft", "none", ""].includes(c)) return fail('calendar must be "google", "microsoft" or "none".');
    calendarProvider = c === "google" || c === "microsoft" ? c : null;
    calendarAccount = calendarProvider ? text(input.calendar_account).slice(0, 200) || null : null;
  } else if (has(input, "calendar_account") && calendarProvider) {
    calendarAccount = text(input.calendar_account).slice(0, 200) || null;
  }

  let contactEmail = current?.contactEmail ?? null;
  if (has(input, "contact_email")) {
    const e = text(input.contact_email).toLowerCase();
    if (e && (!EMAIL.test(e) || e.length > 200)) return fail(`"${e}" isn't an email address.`);
    contactEmail = e || null;
  }
  let contactPhone = current?.contactPhone ?? null;
  if (has(input, "contact_phone")) {
    const p = text(input.contact_phone);
    if (p && (!/^[+\d][\d ()-.]{5,39}$/.test(p))) return fail(`"${p}" isn't a phone number.`);
    contactPhone = p || null;
  }
  let confirmationNote = current?.confirmationNote ?? null;
  if (has(input, "confirmation_note")) confirmationNote = text(input.confirmation_note).slice(0, 500) || null;

  const clockInput = text(input.clock);
  const clock: BookingSettings["clock"] =
    clockInput === "12h" || clockInput === "24h" ? clockInput : current && !has(input, "time_zone") ? current.clock : timeZone.startsWith("America/") ? "12h" : "24h";

  return {
    settings: {
      enabled: has(input, "enabled") ? input.enabled !== false && input.enabled !== "false" : (current?.enabled ?? true),
      timeZone,
      services,
      hours,
      closedDates,
      minNoticeMinutes: typeof notice === "number" ? Math.round(notice * 60) : (current?.minNoticeMinutes ?? 120),
      maxDaysAhead: typeof ahead === "number" ? Math.round(ahead) : (current?.maxDaysAhead ?? 60),
      bufferMinutes: typeof buffer === "number" ? Math.round(buffer) : (current?.bufferMinutes ?? 0),
      stepMinutes: typeof step === "number" ? step : (current?.stepMinutes ?? 30),
      capacity: typeof capacity === "number" ? capacity : (current?.capacity ?? 1),
      clock,
      calendarProvider,
      calendarAccount,
      contactEmail,
      contactPhone,
      confirmationNote,
    },
  };
}

/** "13:30" → "13:30", or "1:30 pm" on a 12-hour clock. */
export function hhmmLabel(hhmm: string, clock: BookingSettings["clock"]) {
  if (clock === "24h") return hhmm;
  const [h, m] = hhmm.split(":").map(Number);
  if (h === 24) return "midnight";
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** 120 → "2 hours", 1440 → "1 day", 45 → "45 minutes". */
export function durationText(minutes: number) {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (minutes > 0 && minutes % 1440 === 0) return plural(minutes / 1440, "day");
  if (minutes > 0 && minutes % 60 === 0) return plural(minutes / 60, "hour");
  return plural(minutes, "minute");
}

export const serviceLine = (s: BookingService) => `${s.name}: ${s.minutes} min${s.price ? `, ${s.price}` : ""}`;

/** Everything a customer will be offered, in plain words. */
export function describeBookingSettings(s: BookingSettings, where: { siteName: string; url: string }) {
  const open = DAY_ORDER.filter((d) => s.hours[d]?.length);
  const closed = DAY_ORDER.filter((d) => !s.hours[d]?.length);
  const lines = [
    `Online booking for ${where.siteName}: ${s.enabled ? "on" : "off"}`,
    `Booking page: ${where.url}`,
    "Services:",
    ...s.services.map((x) => `- ${serviceLine(x)}${x.description ? ` (${x.description})` : ""}`),
    `Opening hours (${s.timeZone}):`,
    ...open.map((d) => `- ${DAY_TITLE[d]}: ${s.hours[d]!.map(([a, b]) => `${hhmmLabel(a, s.clock)}–${hhmmLabel(b, s.clock)}`).join(", ")}`),
    ...(closed.length ? [`- Closed: ${closed.map((d) => DAY_TITLE[d]).join(", ")}`] : []),
  ];
  if (s.closedDates.length) lines.push(`Closed dates: ${s.closedDates.map((d) => `${dayLabel(d)} ${d.slice(0, 4)}`).join(", ")}`);
  lines.push(
    `Bookings ${s.minNoticeMinutes ? `at least ${durationText(s.minNoticeMinutes)} ahead` : "up to the start time"} and up to ${durationText(s.maxDaysAhead * 1440)} ahead; start times every ${durationText(s.stepMinutes)}; ${
      s.bufferMinutes ? `${durationText(s.bufferMinutes)} between bookings; ` : ""
    }${s.capacity} customer${s.capacity === 1 ? "" : "s"} at a time.`,
  );
  lines.push(
    s.calendarProvider
      ? `Calendar: ${s.calendarProvider === "google" ? "Google" : "Microsoft (Outlook)"} calendar${s.calendarAccount ? ` (${s.calendarAccount})` : ""}: its busy times block bookings and each booking is added to it.`
      : "Calendar: none (only the opening hours and other bookings are checked).",
  );
  if (s.contactEmail || s.contactPhone) {
    lines.push(`Shown to customers: ${[s.contactEmail && `replies go to ${s.contactEmail}`, s.contactPhone && `phone ${s.contactPhone}`].filter(Boolean).join(", ")}`);
  }
  if (s.confirmationNote) lines.push(`Note on the confirmation: ${s.confirmationNote}`);
  return lines.join("\n");
}
