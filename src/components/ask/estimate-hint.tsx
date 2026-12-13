import { CircleAlert, Timer } from "lucide-react";
import type { CapWarning } from "@/lib/cap-warning";
import { estimateBasis, estimateSentence, formatCents, formatMinutes, type Estimate } from "@/lib/estimate";

/** "⏱ About 4 minutes, about $0.80 · from 6 similar tasks here", under the message box. */
export function EstimateHint({ estimate, warning }: { estimate: Estimate; warning?: CapWarning | null }) {
  const { minutes, cents } = estimate.range;
  const range = `Usually ${formatMinutes(minutes[0]).replace("about ", "")} to ${formatMinutes(minutes[1]).replace("about ", "")}, ${cents[0] < 5 ? "a few cents" : formatCents(cents[0])} to ${formatCents(cents[1])}. A guess: the task pauses at your spending cap and asks before going over it.`;
  const line = (
    <p data-estimate={estimate.kind} title={range} className="baba-fade inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-muted">
      <Timer aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
      <span className="truncate">
        <span className="font-medium text-foreground">{estimateSentence(estimate)}</span>
        <span className="text-subtle"> · {estimateBasis(estimate)}</span>
      </span>
      <span className="sr-only">. {range}</span>
    </p>
  );
  if (!warning) return line;
  return (
    <div className="flex flex-col items-start gap-1">
      {line}
      <p data-cap-warning={warning.level} role="status" className="baba-fade flex max-w-full items-start gap-1.5 text-xs text-warning">
        <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
        <span>{warning.text}</span>
      </p>
    </div>
  );
}
