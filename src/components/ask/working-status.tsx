"use client";

import { useEffect, useState } from "react";
import { currentActivity } from "@/lib/chat-activity";
import { formatDuration, formatFinishTime } from "@/lib/task-time";
import type { ChatItem } from "@/types/chat";

/**
 * The little star that turns while Baba works: · ✢ ✶ ✻ ✽ and back.
 * Each has U+FE0E after it so phones draw it as a text glyph in Baba's colour, never as a coloured emoji.
 */
const FRAMES = ["·", "✢", "✶", "✻", "✽", "✻", "✶", "✢"].map((c) => `${c}︎`);
const RESTING = 3; // ✻: shown before the animation starts, and the whole time with reduced motion
const FRAME_MS = 120;

/** Turns the star, unless the person has asked their device for less motion. */
function useSpinner() {
  const [frame, setFrame] = useState(RESTING);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => setFrame((f) => (f + 1) % FRAMES.length), FRAME_MS);
    return () => clearInterval(timer);
  }, []);
  return FRAMES[frame];
}

/** The clock, read after the first render (no clock reads while rendering), then every second. */
function useNow(start: number) {
  const [now, setNow] = useState(start);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  return now;
}

/**
 * The line at the bottom of the chat while Baba works: "✻ Writing post.txt 1m 21s".
 * The star turns, the words follow the step Baba is on, and the time counts up from the start of the task.
 */
export function WorkingStatus({ items, startedAt }: { items: readonly ChatItem[]; startedAt?: number }) {
  const glyph = useSpinner();
  const now = useNow(startedAt ?? 0);
  const { verb, rest } = currentActivity(items);
  return (
    <div role="status" className="flex min-w-0 items-center gap-2 py-1.5 text-sm">
      <span aria-hidden="true" className="inline-block w-4 shrink-0 text-center text-base leading-none text-accent">
        {glyph}
      </span>
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="sr-only">Baba is working: </span>
        <span className="shrink-0 font-medium text-accent">{verb}</span>
        {rest && <span className="truncate text-foreground">{rest}</span>}
      </span>
      {startedAt !== undefined && (
        <>
          {/* Screen readers would hear every tick, so they get the start time instead */}
          <span
            aria-hidden="true"
            className="shrink-0 text-xs tabular-nums text-muted"
            title={`Started ${formatFinishTime(startedAt, now)}`}
            suppressHydrationWarning
          >
            {formatDuration(now - startedAt)}
          </span>
          <span className="sr-only" suppressHydrationWarning>
            , started {formatFinishTime(startedAt, now)}
          </span>
        </>
      )}
    </div>
  );
}
