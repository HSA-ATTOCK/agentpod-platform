"use client";

import { CircleAlert, CircleCheck, CirclePause, CircleStop, Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { formatFinishTime, taskTimeLabel } from "@/lib/task-time";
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
