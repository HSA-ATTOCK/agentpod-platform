"use client";

import { CircleAlert, CircleCheck, CirclePause, CircleStop, Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { formatDuration, formatFinishTime, taskTimeLabel } from "@/lib/task-time";
import { cn } from "@/lib/utils";
import type { ChatItem, TaskOutcome } from "@/types/chat";

const ICONS: Record<TaskOutcome, { icon: typeof Clock; className: string }> = {
  done: { icon: CircleCheck, className: "text-success" },
  failed: { icon: CircleAlert, className: "text-danger" },
  stopped: { icon: CircleStop, className: "text-muted" },
  paused: { icon: CirclePause, className: "text-warning" },
};

/** The line under a finished task: "✓ Completed in 3m 12s · 2:31 PM". */
export function TaskTime({ item }: { item: Extract<ChatItem, { type: "task_time" }> }) {
  const { icon: Icon, className } = ICONS[item.outcome];
  const finished = new Date(item.finishedAt);
  // "Today" is read from the clock after the first render (no clock reads while rendering)
  const [now, setNow] = useState(item.finishedAt);
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), 0);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
      <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", className)} />
      <span>{taskTimeLabel(item.outcome, item.startedAt, item.finishedAt)}</span>
      <span aria-hidden="true">·</span>
      {/* Shown in the viewer's own time zone, which a server render can't know */}
      <time dateTime={finished.toISOString()} title={finished.toLocaleString()} suppressHydrationWarning>
        {formatFinishTime(item.finishedAt, now)}
      </time>
    </p>
  );
}

/** While a task runs: "🕒 Working for 1m 05s · started 2:28 PM", ticking every second. */
export function TaskTimer({ startedAt }: { startedAt: number }) {
  // Starts from the start time (no clock reads while rendering), then follows the clock
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
      <Clock aria-hidden="true" className="size-3.5 shrink-0" />
      {/* Screen readers would hear every tick, so they get the start time only */}
      <span aria-hidden="true" suppressHydrationWarning>
        Working for {formatDuration(now - startedAt)}
      </span>
      <span aria-hidden="true">·</span>
      <span suppressHydrationWarning>started {formatFinishTime(startedAt, now)}</span>
    </p>
  );
}
