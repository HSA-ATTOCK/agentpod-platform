"use client";

import { CircleCheck, CircleX, Clock, ExternalLink, Rocket } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { routes } from "@/config/routes";
import { cn } from "@/lib/utils";
import type { ChatItem, DeployProgress } from "@/types/chat";

type DeployProgressItem = Extract<ChatItem, { type: "deploy_progress" }>;

/** With no news for this long, a deploy that hasn't finished is shown as "no update" instead of spinning for ever. */
const STALE_AFTER_MS = 3 * 60_000;

const STAGES = ["Files", "Upload", "Build", "Live"] as const;

const PHASES: Record<DeployProgress["phase"], { label: string; tone: BadgeTone; stage: number }> = {
  preparing: { label: "Getting the files ready", tone: "info", stage: 0 },
  uploading: { label: "Uploading", tone: "info", stage: 1 },
  queued: { label: "Waiting for Vercel", tone: "info", stage: 2 },
  building: { label: "Building", tone: "info", stage: 2 },
  finishing: { label: "Setting up the address", tone: "info", stage: 3 },
  ready: { label: "Live", tone: "success", stage: 4 },
  failed: { label: "Failed", tone: "danger", stage: -1 },
  canceled: { label: "Cancelled", tone: "neutral", stage: -1 },
  timeout: { label: "Still building", tone: "warning", stage: -1 },
};

export const isDeployFinished = (phase: DeployProgress["phase"]) => phase === "ready" || phase === "failed" || phase === "canceled" || phase === "timeout";

function minutesAndSeconds(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Which stage a deploy that stopped got to: the build if Vercel started one, else the upload or the files. */
function stoppedAt(p: DeployProgress) {
  return p.inspectorUrl || p.lines.length ? 2 : p.files ? 1 : 0;
}

/** A Vercel deploy Baba is running: live stage, timer and the latest build log lines, then the link or the error. */
export function DeployProgressCard({ item }: { item: DeployProgressItem }) {
  const p = item.progress;
  const finished = isDeployFinished(p.phase);
  // The clock, ticking while the deploy runs (null on the first render, so the server's page matches)
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    if (finished) return () => clearTimeout(first);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [finished]);

  const stale = !finished && now !== null && now - p.updatedAt > STALE_AFTER_MS;
  const elapsed = (finished || stale || now === null ? p.updatedAt : now) - p.startedAt;
  const phase = PHASES[p.phase];
  const current = phase.stage >= 0 ? phase.stage : stoppedAt(p);
  const failedStage = p.phase === "failed" || p.phase === "canceled" ? current : -1;

  const title =
    p.phase === "ready"
      ? `${p.project} is on Vercel`
      : p.phase === "failed"
        ? `Vercel couldn't put ${p.project} online`
        : p.phase === "canceled"
          ? `The ${p.project} deploy was cancelled`
          : `Putting ${p.project} on Vercel`;
  const Icon = p.phase === "ready" ? CircleCheck : p.phase === "failed" || p.phase === "canceled" ? CircleX : p.phase === "timeout" || stale ? Clock : Rocket;

  return (
    <section aria-label={`Vercel deploy: ${p.project}`} className="relative overflow-hidden rounded-card border border-border bg-surface-raised p-4">
      <div
        aria-hidden="true"
        className={cn("absolute inset-y-0 left-0 w-1", p.phase === "ready" ? "bg-success" : p.phase === "failed" ? "bg-danger" : p.phase === "canceled" ? "bg-subtle" : "bg-info")}
      />
      <div className="flex flex-col gap-3 pl-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Icon
              aria-hidden="true"
              className={cn("size-5 shrink-0", p.phase === "ready" ? "text-success" : p.phase === "failed" ? "text-danger" : p.phase === "canceled" ? "text-muted" : "text-info")}
            />
            <h3 className="min-w-0 break-words text-sm font-semibold text-foreground">{title}</h3>
          </div>
          <div className="flex items-center gap-2">
            {/* The stage is announced to screen readers when it changes (not the ticking clock) */}
            <span role="status" aria-live="polite">
              <Badge tone={stale ? "warning" : phase.tone}>{stale ? "No update" : phase.label}</Badge>
            </span>
            <span className="font-mono text-xs tabular-nums text-muted" aria-label={`Time so far: ${minutesAndSeconds(elapsed)}`}>
              {minutesAndSeconds(elapsed)}
            </span>
          </div>
        </div>

        <ol className="flex flex-wrap items-center gap-x-1 gap-y-1 text-xs sm:gap-x-1.5" aria-label="Stages">
          {STAGES.map((stage, i) => {
            const done = p.phase === "ready" || i < current;
            const active = !finished && !stale && i === current;
            const failed = i === failedStage;
            return (
              <li key={stage} className="flex items-center gap-1.5">
                {i > 0 && <span aria-hidden="true" className={cn("hidden h-px w-6 sm:block", done || active ? "bg-accent/60" : "bg-border")} />}
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 sm:px-2",
                    failed ? "bg-danger/15 text-danger" : done ? "bg-accent/15 text-accent" : active ? "bg-info/15 text-info" : "text-subtle",
                  )}
                >
                  {active ? <Spinner className="size-3" /> : failed ? <CircleX aria-hidden="true" className="size-3" /> : done ? <CircleCheck aria-hidden="true" className="size-3" /> : null}
                  {stage}
                  <span className="sr-only">{failed ? " (failed)" : done ? " (done)" : active ? " (in progress)" : " (not started)"}</span>
                </span>
              </li>
            );
          })}
        </ol>

        {p.lines.length > 0 && (
          <div>
            <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-subtle">{finished ? "End of the build log" : "Build log (latest)"}</p>
            <pre role="log" className="max-h-40 overflow-auto whitespace-pre-wrap rounded-control [overflow-wrap:anywhere] border border-border bg-surface p-2.5 font-mono text-[11px] leading-relaxed text-muted">
              {p.lines.join("\n")}
            </pre>
          </div>
        )}

        {p.phase === "ready" && p.url && (
          <div className="flex flex-wrap items-center gap-3">
            <a
              href={p.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 items-center gap-1.5 rounded-control bg-accent px-3 text-xs font-semibold text-accent-foreground transition-colors hover:bg-accent-hover"
            >
              Open the site <ExternalLink aria-hidden="true" className="size-3.5" />
            </a>
            <span className="min-w-0 break-all text-xs text-muted">{p.url.replace(/^https:\/\//, "")}</span>
          </div>
        )}
        {p.phase === "ready" && !p.production && (
          <p className="text-xs text-muted">This is a test address: Vercel may ask visitors to sign in unless the project&apos;s Deployment Protection is off.</p>
        )}
        {p.message && (p.phase === "failed" || p.phase === "ready") && (
          <p className={cn("text-xs", p.phase === "failed" ? "text-danger" : "text-warning")}>{p.phase === "failed" ? `Vercel says: ${p.message}` : `Not every address could be set up: ${p.message}`}</p>
        )}
        {p.phase === "failed" && <p className="text-xs text-muted">Baba reads the error and tells you what it will fix.</p>}
        {p.phase === "timeout" && <p className="text-xs text-muted">Vercel is taking longer than usual. Baba checks again and tells you when it&apos;s online.</p>}
        {stale && <p className="text-xs text-muted">No news from this deploy for a few minutes. Baba tells you here how it went.</p>}
        {!finished && !stale && (
          <p className="text-xs text-muted">
            {p.files ? `${p.files} files. ` : ""}Usually 1 to 5 minutes. You can leave this page: Baba carries on and tells you when it&apos;s done.
          </p>
        )}

        {finished && (
          <Link
            href={`${routes.sites}/vercel/${encodeURIComponent(p.project)}`}
            className="inline-flex w-fit items-center gap-1 text-xs font-medium text-accent underline-offset-2 hover:underline"
          >
            Domains, history and roll back in Websites
          </Link>
        )}
        {p.inspectorUrl && (
          <a href={p.inspectorUrl} target="_blank" rel="noopener noreferrer" className="inline-flex w-fit items-center gap-1 text-xs font-medium text-muted underline-offset-2 hover:text-foreground hover:underline">
            Build details on Vercel <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        )}
      </div>
    </section>
  );
}
