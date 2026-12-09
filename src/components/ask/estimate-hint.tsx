import { Timer } from "lucide-react";
import { estimateBasis, estimateSentence, formatCents, formatMinutes, type Estimate } from "@/lib/estimate";

/** "⏱ About 4 minutes, about $0.80 · from 6 similar tasks here", under the message box. */
export function EstimateHint({ estimate }: { estimate: Estimate }) {
  const { minutes, cents } = estimate.range;
  const range = `Usually ${formatMinutes(minutes[0]).replace("about ", "")} to ${formatMinutes(minutes[1]).replace("about ", "")}, ${cents[0] < 5 ? "a few cents" : formatCents(cents[0])} to ${formatCents(cents[1])}. A guess: the task pauses at your spending cap and asks before going over it.`;
  return (
    <p data-estimate={estimate.kind} title={range} className="baba-fade inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-muted">
      <Timer aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
      <span className="truncate">
        <span className="font-medium text-foreground">{estimateSentence(estimate)}</span>
        <span className="text-subtle"> · {estimateBasis(estimate)}</span>
      </span>
      <span className="sr-only">. {range}</span>
    </p>
  );
}
