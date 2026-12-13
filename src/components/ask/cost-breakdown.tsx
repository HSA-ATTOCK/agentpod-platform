"use client";

import { ChevronDown, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { routes } from "@/config/routes";
import type { CostBreakdown } from "@/lib/baba/cost-breakdown";
import { cn } from "@/lib/utils";

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/**
 * "Where did it go?" under a chat's cost: what each agent (Baba, the Website Builder, the QA
 * Reviewer…) and each sub-task cost, from Claude's per-thread figures (see lib/baba/cost-breakdown).
 */
export function CostBreakdownPanel({ conversationId }: { conversationId: string }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ loading: boolean; data?: CostBreakdown; error?: string }>({ loading: false });
  const [allSteps, setAllSteps] = useState(false);

  async function load() {
    setState((s) => ({ ...s, loading: true, error: undefined }));
    try {
      const response = await fetch(`/api/baba/cost?conversation=${encodeURIComponent(conversationId)}`, { cache: "no-store" });
      const body = (await response.json().catch(() => ({}))) as CostBreakdown & { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Couldn't load the breakdown.");
      setState({ loading: false, data: body });
    } catch (error) {
      setState({ loading: false, error: error instanceof Error ? error.message : "Couldn't load the breakdown." });
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !state.data && !state.loading) void load();
  }

  const data = state.data;
  // The biggest specialist, if it's a large share: that's the model worth changing
  const heavy = data?.agents.find((a) => !a.isBaba && pct(a.cents, data.totalCents) >= 25);
  const steps = data ? (allSteps ? data.steps : data.steps.slice(0, 5)) : [];

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-2 hover:underline"
      >
        Where did it go?
        <ChevronDown aria-hidden="true" className={cn("size-3.5 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="mt-2.5 space-y-3 rounded-xl border border-border bg-surface-raised p-3" aria-busy={state.loading || undefined}>
          {state.loading && !data && (
            <p className="flex items-center gap-2 text-xs text-muted">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> Asking Claude…
            </p>
          )}
          {state.error && (
            <p role="alert" className="text-xs text-danger">
              {state.error}{" "}
              <button type="button" onClick={() => void load()} className="font-medium underline">
                Try again
              </button>
            </p>
          )}
          {data && (
            <>
              <ul className="space-y-2.5" aria-label="Cost by agent">
                {data.agents.map((agent) => (
                  <li key={agent.name} className="text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 text-foreground">
                        <span className="font-medium">{agent.name}</span>
                        <span className="text-subtle">
                          {" "}
                          · {agent.models.join(", ")}
                          {!agent.isBaba && agent.runs > 1 ? ` · ${agent.runs} sub-tasks` : ""}
                        </span>
                      </span>
                      <span className="shrink-0 font-medium tabular-nums text-foreground">
                        {usd(agent.cents)} <span className="font-normal text-subtle">{pct(agent.cents, data.totalCents)}%</span>
                      </span>
                    </div>
                    <div aria-hidden="true" className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface">
                      <div className={cn("h-full rounded-full", agent.isBaba ? "bg-accent" : "bg-info")} style={{ width: `${Math.min(100, pct(agent.cents, data.totalCents))}%` }} />
                    </div>
                  </li>
                ))}
                {data.otherCents > 0 && (
                  <li className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="text-muted" title="Claude also charges for the time a task runs, and rounds each agent's figure to the cent">
                      Running time and rounding
                    </span>
                    <span className="shrink-0 tabular-nums text-muted">
                      {usd(data.otherCents)} <span className="text-subtle">{pct(data.otherCents, data.totalCents)}%</span>
                    </span>
                  </li>
                )}
              </ul>

              {steps.length > 0 && (
                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">Most expensive sub-tasks</p>
                  <ol className="space-y-1.5">
                    {steps.map((step) => (
                      <li key={step.threadId} className="flex items-start justify-between gap-2 text-xs">
                        <span className="min-w-0">
                          <span className="block text-foreground">{step.task ?? `${step.agent} sub-task`}</span>
                          <span className="block text-[11px] text-subtle">
                            {step.agent} · {step.model}
                            {step.running ? " · still working" : ""}
                          </span>
                        </span>
                        <span className="shrink-0 tabular-nums text-foreground">{usd(step.cents)}</span>
                      </li>
                    ))}
                  </ol>
                  {data.steps.length > 5 && (
                    <button type="button" onClick={() => setAllSteps(!allSteps)} className="mt-1.5 text-xs font-medium text-accent underline-offset-2 hover:underline">
                      {allSteps ? "Show fewer" : `Show all ${data.steps.length}`}
                    </button>
                  )}
                </div>
              )}

              <div className="space-y-1.5 border-t border-border pt-2.5 text-[11px] leading-relaxed text-muted">
                {heavy && (
                  <p>
                    The {heavy.name} used {pct(heavy.cents, data.totalCents)}% of this chat on {heavy.models.join(", ")}. The model under the message box is
                    used for Baba and every specialist in this chat (and you can pick one for each agent there); with none picked,
                    each uses the model the platform admin set in{" "}
                    <Link href={`${routes.admin}/agents`} className="inline-flex items-center gap-0.5 font-medium text-accent underline-offset-2 hover:underline">
                      Admin → Agents <ExternalLink aria-hidden="true" className="size-3" />
                    </Link>
                    .
                  </p>
                )}
                {data.sessions > 1 && <p>This chat changed model {data.sessions - 1} time{data.sessions === 2 ? "" : "s"}: the figures cover every part.</p>}
                {data.partial && <p>An agent is still working, so its figure isn&apos;t final.</p>}
                <button type="button" onClick={() => void load()} disabled={state.loading} className="inline-flex items-center gap-1 font-medium text-accent underline-offset-2 hover:underline disabled:opacity-50">
                  <RefreshCw aria-hidden="true" className={cn("size-3", state.loading && "animate-spin")} /> Refresh
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
