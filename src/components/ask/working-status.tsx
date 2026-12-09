"use client";

import { Orbit, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { currentActivity, type ActivityKind } from "@/lib/chat-activity";
import { formatDuration, formatFinishTime } from "@/lib/task-time";
import { cn } from "@/lib/utils";
import type { ChatItem } from "@/types/chat";

/** U+FE0E after a symbol asks phones to draw it as text in Baba's colour, never as a coloured emoji. */
const text = (chars: string[]) => chars.map((c) => `${c}︎`);

/**
 * The two kinds drawn with text symbols that change frame by frame.
 * `rest` is the frame shown before the animation starts, and the whole time with reduced motion.
 */
const SPINNERS = {
  // Writing, editing, building: a star that turns
  making: { frames: text(["·", "✢", "✶", "✻", "✽", "✻", "✶", "✢"]), ms: 120, rest: 3, className: "text-base text-accent" },
  // Running code, installing, using a connected app: a quick braille spinner
  running: { frames: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], ms: 80, rest: 0, className: "text-lg text-accent" },
};

/** The verb's colour for each kind (the shimmer runs over it). */
const VERB_COLOUR: Record<ActivityKind, string> = {
  thinking: "text-muted",
  making: "text-accent",
  looking: "text-info",
  running: "text-accent",
  team: "text-success",
  waiting: "text-warning",
};

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** A symbol spinner: steps through its frames, unless the person has asked their device for less motion. */
function Spinner({ kind }: { kind: keyof typeof SPINNERS }) {
  const { frames, ms, rest, className } = SPINNERS[kind];
  const [frame, setFrame] = useState(rest);
  useEffect(() => {
    if (reducedMotion()) return;
    const timer = setInterval(() => setFrame((f) => (f + 1) % frames.length), ms);
    return () => clearInterval(timer);
  }, [frames.length, ms]);
  return <span className={cn("inline-block w-4 text-center leading-none", className)}>{frames[frame]}</span>;
}

/**
 * The glyph at the start of the line: a different one for each kind of work. It pops in each time the kind changes.
 * - thinking: three bouncing dots · making: a turning star · looking: a magnifying glass circling as if scanning
 * - running: a braille spinner · team: an orbit that spins · waiting: a pulsing amber dot
 */
function Glyph({ kind }: { kind: ActivityKind }) {
  let inner;
  if (kind === "looking") {
    inner = <Search className="baba-orbit size-3.5 text-info" strokeWidth={2.5} />;
  } else if (kind === "team") {
    inner = <Orbit className="size-4 animate-spin text-success [animation-duration:2.2s]" />;
  } else if (kind === "thinking") {
    // Baba's original three bouncing dots
    inner = (
      <span className="inline-flex w-4 items-center justify-center gap-0.5">
        <span className="size-1 animate-bounce rounded-full bg-accent" />
        <span className="size-1 animate-bounce rounded-full bg-accent [animation-delay:150ms]" />
        <span className="size-1 animate-bounce rounded-full bg-accent [animation-delay:300ms]" />
      </span>
    );
  } else if (kind === "waiting") {
    inner = <span className="inline-block w-4 animate-pulse text-center text-sm leading-none text-warning">●</span>;
  } else {
    inner = <Spinner kind={kind} />;
  }
  return (
    <span aria-hidden="true" className="baba-pop inline-flex w-4 shrink-0 items-center justify-center">
      {inner}
    </span>
  );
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
 * The symbol and its colour follow the kind of work (thinking, making, looking things up, running,
 * a specialist working, waiting for you), the words follow the step Baba is on, a shimmer runs over
 * the verb, and the time counts up from the start of the task.
 */
export function WorkingStatus({ items, startedAt }: { items: readonly ChatItem[]; startedAt?: number }) {
  const now = useNow(startedAt ?? 0);
  const { verb, rest, kind } = currentActivity(items);
  return (
    <div role="status" data-kind={kind} className="flex min-w-0 items-center gap-2 py-1.5 text-sm">
      <Glyph key={kind} kind={kind} />
      {/* Keyed by the words, so each new step fades in */}
      <span key={`${verb} ${rest}`} className="baba-fade flex min-w-0 items-baseline gap-1.5">
        <span className="sr-only">Baba is working: </span>
        <span className={cn("baba-shimmer shrink-0 font-medium", VERB_COLOUR[kind])}>{verb}</span>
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
