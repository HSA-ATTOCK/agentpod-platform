"use client";

import { CircleCheck, CircleX, Clock, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { copyProgressView } from "@/lib/site-import/copy-progress";
import { cn } from "@/lib/utils";
import type { ChatItem } from "@/types/chat";

type CopyProgressItem = Extract<ChatItem, { type: "copy_progress" }>;

/** An exact website copy Baba is making: pages and files so far, a bar and a clock, then the result. */
export function CopyProgressCard({ item }: { item: CopyProgressItem }) {
  const p = item.progress;
  const done = p.phase === "done";
  const failed = p.phase === "failed";
  // The clock, ticking while the copy runs (null on the first render, so the server's page matches)
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    if (done || failed) return () => clearTimeout(first);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [done, failed]);

  const view = copyProgressView(p, now ?? p.updatedAt);
  const stale = view.badge.label === "No update";
  const Icon = done ? CircleCheck : failed ? CircleX : stale ? Clock : Copy;
  const title = done ? `Copied ${p.site}` : failed ? `Couldn't copy ${p.site}` : `Copying ${p.site}`;

  return (
    <section aria-label={`Website copy: ${p.site}`} className="relative overflow-hidden rounded-card border border-border bg-surface-raised p-4">
      <div aria-hidden="true" className={cn("absolute inset-y-0 left-0 w-1", done ? "bg-success" : failed ? "bg-danger" : "bg-info")} />
      <div className="flex flex-col gap-3 pl-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Icon aria-hidden="true" className={cn("size-5 shrink-0", done ? "text-success" : failed ? "text-danger" : "text-info")} />
            <h3 className="min-w-0 break-words text-sm font-semibold text-foreground">{title}</h3>
          </div>
          <div className="flex items-center gap-2">
            <span role="status" aria-live="polite">
              <Badge tone={view.badge.tone}>{view.badge.label}</Badge>
            </span>
            <span className="font-mono text-xs tabular-nums text-muted" aria-label={`Time so far: ${view.elapsed}`}>
              {view.elapsed}
            </span>
          </div>
        </div>
        {view.percent !== null && (
          <div
            role="progressbar"
            aria-label="Copy progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={view.percent}
            className="h-2 overflow-hidden rounded-full bg-border"
          >
            <div className={cn("h-full rounded-full transition-[width] duration-500", done ? "bg-success" : "bg-info")} style={{ width: `${view.percent}%` }} />
          </div>
        )}
        <div className="space-y-0.5">
          {view.lines.map((line) => (
            <p key={line} className={cn("break-words text-xs", failed ? "text-danger" : "text-muted")}>
              {line}
            </p>
          ))}
        </div>
      </div>
    </section>
  );
}
