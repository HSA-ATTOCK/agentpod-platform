"use client";

import { ChevronDown } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Shows the first part of something long (a long prompt, a long interim report) with
 * "Show more" / "Show less", so the chat doesn't become one endless page.
 * Short content is shown as it is, with no button.
 */
export function Clamped({
  children,
  maxHeight = 240,
  className,
  fadeClassName = "from-surface-raised",
  label = "message",
}: {
  children: ReactNode;
  /** Height in px shown while collapsed. */
  maxHeight?: number;
  className?: string;
  /** The background the fade blends into (a Tailwind `from-…` class). */
  fadeClassName?: string;
  /** What's being expanded, for screen readers ("Show more of this message"). */
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  // Measured after layout and whenever the content's size changes (a reply streaming in, fonts loading)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A little slack, so content just over the limit isn't hidden behind a button for one line
    const measure = () => setOverflows(el.scrollHeight > maxHeight + 48);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [maxHeight]);

  const collapsed = overflows && !expanded;
  return (
    <div className={className}>
      <div
        ref={ref}
        id={id}
        className={cn("relative", collapsed && "overflow-hidden")}
        style={collapsed ? { maxHeight } : undefined}
      >
        {children}
        {collapsed && <div aria-hidden="true" className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t to-transparent", fadeClassName)} />}
      </div>
      {overflows && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls={id}
          aria-label={expanded ? `Show less of this ${label}` : `Show more of this ${label}`}
          className="mt-2 inline-flex items-center gap-1 rounded-md text-xs font-medium text-accent transition-colors hover:text-accent-hover"
        >
          {expanded ? "Show less" : "Show more"}
          <ChevronDown aria-hidden="true" className={cn("size-3.5 transition-transform", expanded && "rotate-180")} />
        </button>
      )}
    </div>
  );
}
