/**
 * Wording for the time line under each Ask Baba task ("Completed in 3m 12s · 2:31 PM").
 * No "server-only"/"use client": unit tests use this file directly.
 */
import type { TaskOutcome } from "@/types/chat";

/** "8s", "3m 12s", "1h 04m". */
export function formatDuration(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

/** "2:31 PM" for today, "Dec 5, 2:31 PM" for another day (in the viewer's own time zone). */
export function formatFinishTime(at: number, now = Date.now(), locale?: string) {
  const date = new Date(at);
  const time = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const day = date.toLocaleDateString(locale, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
  return `${day}, ${time}`;
}

const LABELS: Record<TaskOutcome, string> = {
  done: "Completed in",
  failed: "Stopped with a problem after",
  stopped: "Stopped by you after",
  paused: "Paused at the spending cap after",
};

/** e.g. "Completed in 3m 12s". */
export function taskTimeLabel(outcome: TaskOutcome, startedAt: number, finishedAt: number) {
  return `${LABELS[outcome]} ${formatDuration(finishedAt - startedAt)}`;
}

/**
 * The start and end shown for a task. The servers' times are used when both are known (they agree with
 * each other); otherwise this computer's for both. Never one of each: a computer clock that is a minute
 * fast would turn a 70-second task into "Completed in 10s".
 */
export function taskTimes(local: { start: number; end: number }, server: { start?: number; end?: number }) {
  const { start, end } = server.start && server.end ? { start: server.start, end: server.end } : local;
  return { start, end: Math.max(start, end) };
}
