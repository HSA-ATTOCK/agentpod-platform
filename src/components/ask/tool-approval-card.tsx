"use client";

import { CircleCheck, CircleX, RotateCcw, ShieldAlert, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { routes } from "@/config/routes";
import { undoBabaAction } from "@/lib/baba/client";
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
  /** Saves a change to this card (the undo marked done). */
  onUpdate?: (patch: Partial<ToolApprovalItem>) => void;
};

/** "Undo" under an approved step that can be put back (asks once more first: undoing is a change too). */
function UndoRow({ undo, onDone }: { undo: NonNullable<ToolApprovalItem["undo"]>; onDone: () => void }) {
  const [stage, setStage] = useState<"idle" | "confirm" | "busy">("idle");
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  if (undo.done) {
    return (
      <p role="status" className="flex items-center gap-1.5 text-xs text-muted">
        <RotateCcw aria-hidden="true" className="size-3.5" />
        Undone: {undo.label}.
      </p>
    );
  }
  async function run() {
    setStage("busy");
    setMessage(undefined);
    try {
      const text = await undoBabaAction(undo.id);
      setMessage({ ok: true, text });
      onDone();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "Couldn't undo it. Please try again." });
      setStage("idle");
    }
  }
  return (
    <div className="flex flex-col gap-2 rounded-control border border-border bg-surface p-3">
      {stage === "idle" ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted">Changed your mind? You can undo this for 7 days.</p>
          <Button variant="secondary" size="sm" onClick={() => setStage("confirm")}>
            <RotateCcw aria-hidden="true" className="size-3.5" />
            Undo
          </Button>
        </div>
      ) : (
        <div role="group" aria-label="Confirm undo" className="flex flex-col gap-2">
          <p className="text-sm text-foreground">Undo: {undo.label}?</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={run} loading={stage === "busy"} disabled={stage === "busy"}>
              Yes, undo
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setStage("idle")} disabled={stage === "busy"}>
              Keep it
            </Button>
          </div>
        </div>
      )}
      {message && (
        <p role={message.ok ? "status" : "alert"} className={cn("text-xs", message.ok ? "text-success" : "text-danger")}>
          {message.text}
        </p>
      )}
    </div>
  );
}

/** Baba paused before an action and needs the user's OK. */
export function ToolApprovalCard({ item, onDecide, canTrust = false, onUpdate }: ToolApprovalCardProps) {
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
          {item.status === "pending" && <Badge tone="warning">{item.secondPerson ? "Needs a second person" : "Needs your approval"}</Badge>}
          {item.status === "approved" && <Badge tone="success">Approved</Badge>}
          {item.status === "rejected" && <Badge tone="neutral">{item.skipped ? "Skipped" : "Rejected"}</Badge>}
        </div>

        {item.status === "pending" && item.secondPerson && (
          <p data-testid="second-person-note" className="flex items-start gap-2 rounded-control border border-warning/40 bg-warning/10 p-3 text-sm text-foreground">
            <Users aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
            <span>
              {item.secondPerson.reason}: this workspace needs a second OK. Another owner or admin has to approve it, not the person who asked. Anyone can
              reject it.
            </span>
          </p>
        )}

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
            {item.status === "approved" ? "Approved — Baba is continuing." : item.skipped ? "Skipped — you sent a new message, so Baba is doing that instead." : "Rejected — Baba won't do this."}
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
        {item.status === "approved" && item.undo && <UndoRow undo={item.undo} onDone={() => onUpdate?.({ undo: { ...item.undo!, done: true } })} />}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    </section>
  );
}
