/**
 * Scheduled website changes (pure helpers): "put version 4 live on 20 December at 9:00 and
 * version 3 back on 2 January". The server side is src/lib/sites/scheduled-updates.ts.
 */

export type ScheduleTarget = "preview" | "live";
export type ScheduleStatus = "pending" | "running" | "done" | "failed" | "cancelled";

export type ScheduledUpdate = {
  id: string;
  siteId: string;
  siteName: string;
  version: number;
  target: ScheduleTarget;
  runAt: string;
  status: ScheduleStatus;
  error: string | null;
  doneAt: string | null;
};

/** A change must be at least this far ahead (the check runs every minute or few). */
export const MIN_AHEAD_MS = 5 * 60_000;
export const MAX_AHEAD_MS = 366 * 86_400_000;
/** Waiting changes per website. */
export const MAX_PENDING_PER_SITE = 20;

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})$/i;

/** The time a change should happen: an ISO date and time WITH its time zone (no guessing). */
export function parseRunAt(value: unknown, now: Date): { ok: true; at: Date } | { ok: false; error: string } {
  const m = typeof value === "string" ? ISO.exec(value.trim()) : null;
  if (!m) return { ok: false, error: "Give the date and time with the time zone, e.g. 2027-12-20T09:00:00+00:00 (Z means UTC)." };
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i] ?? 0));
  const daysInMonth = mo >= 1 && mo <= 12 ? new Date(Date.UTC(y, mo, 0)).getUTCDate() : 0;
  if (!daysInMonth || d < 1 || d > daysInMonth || h > 23 || mi > 59 || s > 59) return { ok: false, error: "That date doesn't exist. Check the day and month." };
  const zone = m[8].toUpperCase();
  const offsetMin = zone === "Z" ? 0 : (zone[0] === "-" ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)));
  const at = new Date(Date.UTC(y, mo - 1, d, h, mi, s, Number((m[7] ?? "0").padEnd(3, "0"))) - offsetMin * 60_000);
  if (at.getTime() - now.getTime() < MIN_AHEAD_MS) return { ok: false, error: "That time has passed or is less than 5 minutes away. Pick a later time." };
  if (at.getTime() - now.getTime() > MAX_AHEAD_MS) return { ok: false, error: "Pick a time within the next year." };
  return { ok: true, at };
}

export function cleanTarget(value: unknown): ScheduleTarget | null {
  const t = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!t || t === "preview") return "preview";
  return t === "live" ? "live" : null;
}

/** "Mon 20 Dec 2027, 09:00 UTC" */
export function whenText(at: Date) {
  const day = at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).replace(",", "");
  return `${day}, ${at.toISOString().slice(11, 16)} UTC`;
}

export const targetText = (target: ScheduleTarget) => (target === "live" ? "the live website" : "the preview link");

const STATUS: Record<ScheduleStatus, (u: ScheduledUpdate) => string> = {
  pending: () => "waiting",
  running: () => "happening now",
  done: () => "done",
  failed: (u) => `didn't work: ${u.error ?? "unknown problem"}`,
  cancelled: () => "cancelled",
};

const line = (u: ScheduledUpdate) => `- [${u.id}] "${u.siteName}": version ${u.version} on ${targetText(u.target)}, ${whenText(new Date(u.runAt))} (${STATUS[u.status](u)})`;

/** For Baba (site_scheduled_updates) and the website page: waiting changes soonest first, then recent results. */
export function scheduledUpdatesText(rows: ScheduledUpdate[]) {
  if (!rows.length) return "No scheduled website changes.";
  const time = (u: ScheduledUpdate) => new Date(u.runAt).getTime();
  const waiting = rows.filter((u) => u.status === "pending" || u.status === "running").sort((a, b) => time(a) - time(b));
  const results = rows.filter((u) => !waiting.includes(u)).sort((a, b) => time(b) - time(a)).slice(0, 10);
  return [
    ...(waiting.length ? ["Scheduled website changes (times in UTC):", ...waiting.map(line)] : ["No scheduled website changes waiting."]),
    ...(results.length ? ["Recent results:", ...results.map(line)] : []),
  ].join("\n");
}

/** The bell notice after a scheduled change ran (error = why it didn't work). */
export function scheduleNotice(u: ScheduledUpdate, error: string | null) {
  if (!error) return { title: `Scheduled change done: "${u.siteName}"`, body: `Version ${u.version} is now on ${targetText(u.target)}.` };
  const body = `Version ${u.version} wasn't put on ${targetText(u.target)}: ${error}`;
  return { title: `Scheduled change didn't work: "${u.siteName}"`, body: body.length > 400 ? `${body.slice(0, 399)}…` : body };
}
