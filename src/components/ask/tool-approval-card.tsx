"use client";

import { CircleCheck, CircleX, ShieldAlert, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { routes } from "@/config/routes";
import { cn } from "@/lib/utils";
import type { ChatItem } from "@/types/chat";

type ToolApprovalItem = Extract<ChatItem, { type: "tool_approval" }>;
type TrustDuration = "hour" | "day" | "always";

const DURATION_LABEL: Record<TrustDuration, string> = { hour: "For 1 hour", day: "For 1 day", always: "Until I remove it" };

/** "until 3:45 pm", "until Tue 9 Dec, 3:45 pm" or "until you remove it". */
function untilText(until: string | null) {
  if (until === null) return "until you remove it";
  const at = new Date(until);
  const sameDay = at.toDateString() === new Date().toDateString();
  return `until ${at.toLocaleString(undefined, sameDay ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`;
}

type ToolApprovalCardProps = {
  item: ToolApprovalItem;
  /** Sends the decision to Claude (with `trust`: and allows this kind of step for a while). Throws if it fails. */
  onDecide: (allow: boolean, trust?: TrustDuration) => Promise<void>;
  /** Owners and admins may approve with a trust, when the step offers one. */
  canTrust?: boolean;
};

/** Baba paused before an action and needs the user's OK. */
export function ToolApprovalCard({ item, onDecide, canTrust = false }: ToolApprovalCardProps) {
  const [busy, setBusy] = useState<"allow" | "deny" | TrustDuration | null>(null);
  const [error, setError] = useState<string>();
  const trust = canTrust ? item.trust : undefined;

  async function decide(allow: boolean, trustFor?: TrustDuration) {
    setBusy(trustFor ?? (allow ? "allow" : "deny"));
    setError(undefined);
    try {
      await onDecide(allow, trustFor);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send your answer. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  const accent = item.status === "approved" ? "bg-success" : item.status === "rejected" ? "bg-subtle" : "bg-warning";

  return (
    <section
      aria-label={`Approval request: ${item.toolName}`}
      className="relative overflow-hidden rounded-card border border-border bg-surface-raised p-4"
    >
      <div aria-hidden="true" className={cn("absolute inset-y-0 left-0 w-1", accent)} />
      <div className="flex flex-col gap-3 pl-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert aria-hidden="true" className="size-5 text-warning" />
            <h3 className="text-sm font-semibold text-foreground">Baba needs your OK: {item.toolName}</h3>
          </div>
          {item.status === "pending" && <Badge tone="warning">Needs your approval</Badge>}
          {item.status === "approved" && <Badge tone="success">Approved</Badge>}
          {item.status === "rejected" && <Badge tone="neutral">Rejected</Badge>}
        </div>

        <div className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-control border border-border bg-surface p-3 text-sm leading-relaxed text-foreground">
          {item.summary}
        </div>

        {item.status === "pending" ? (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => decide(true)} loading={busy === "allow"} disabled={busy !== null}>
              Approve
            </Button>
            <Button variant="ghost" onClick={() => decide(false)} loading={busy === "deny"} disabled={busy !== null}>
              Reject
            </Button>
          </div>
        ) : (
          <p role="status" className={cn("flex items-center gap-2 text-sm font-medium", item.status === "approved" ? "text-success" : "text-muted")}>
            {item.status === "approved" ? <CircleCheck aria-hidden="true" className="size-4" /> : <CircleX aria-hidden="true" className="size-4" />}
            {item.status === "approved" ? "Approved — Baba is continuing." : "Rejected — Baba won't do this."}
          </p>
        )}
        {item.status === "pending" && trust && (
          <div role="group" aria-label={`Approve and allow ${trust.label} without asking`} className="rounded-control border border-border bg-surface p-3">
            <p className="text-xs text-muted">
              <ShieldCheck aria-hidden="true" className="mr-1 inline size-3.5 align-[-2px] text-accent" />
              Approve, and let Baba do {trust.label} without asking:
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {trust.durations.map((duration) => (
                <Button key={duration} variant="secondary" size="sm" onClick={() => decide(true, duration)} loading={busy === duration} disabled={busy !== null}>
                  {DURATION_LABEL[duration]}
                </Button>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-subtle">
              It shows in the change log, and you can remove it any time in{" "}
              <Link href={`${routes.settings}?tab=ai`} className="underline underline-offset-2 hover:text-foreground">
                Settings → AI &amp; spending
              </Link>
              .
            </p>
          </div>
        )}
        {item.status === "approved" && item.trustedUntil !== undefined && item.trust && (
          <p className="flex items-start gap-1.5 text-xs text-muted">
            <ShieldCheck aria-hidden="true" className="mt-px size-3.5 shrink-0 text-accent" />
            <span>
              Baba won&apos;t ask again for {item.trust.label} {untilText(item.trustedUntil)}.{" "}
              <Link href={`${routes.settings}?tab=ai`} className="underline underline-offset-2 hover:text-foreground">
                Change
              </Link>
            </span>
          </p>
        )}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    </section>
  );
}
