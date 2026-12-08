import { ClipboardList, Download, Loader2, MessageSquarePlus } from "lucide-react";
import type { ReactNode } from "react";
import { fileKindMeta, getTaskDetails, toolMeta } from "@/lib/chat-meta";
import { groupSteps } from "@/lib/chat/steps";
import type { Conversation } from "@/types/chat";
import { StepStatusIcon } from "./step-status-icon";
import { FileDownloadLink } from "@/components/ui/file-download-link";
import { CostBreakdownPanel } from "./cost-breakdown";

function formatUsd(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">{title}</h3>
      {children}
    </section>
  );
}

/** A chat this long (messages sent) or this expensive gets a stronger nudge to carry on afresh. */
const LONG_CHAT_MESSAGES = 12;
const LONG_CHAT_CENTS = 500;

/** What Baba is doing for the current task: cost, plan, files, sources, tools. */
export function TaskDetails({
  conversation,
  onContinueFresh,
  continuingFresh,
}: {
  conversation: Conversation | null;
  /** "Continue in a fresh chat" (set when the chat can: started, not busy, and you can write). */
  onContinueFresh?: () => void;
  continuingFresh?: boolean;
}) {
  const { steps, files, sources, tools } = getTaskDetails(conversation);
  const cost = conversation?.cost;
  const isEmpty = steps.length + files.length + sources.length + tools.length === 0 && !cost;

  if (isEmpty) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center">
        <div className="mb-4 flex size-12 items-center justify-center rounded-xl border border-border bg-surface-raised text-subtle">
          <ClipboardList aria-hidden="true" className="size-6" />
        </div>
        <p className="mb-1 text-sm font-semibold text-foreground">Ready when you are</p>
        <p className="text-xs text-muted">
          Once you start a task, Baba&apos;s plan, the tools it uses and any approvals will appear here.
        </p>
      </div>
    );
  }

  const done = steps.filter((s) => s.status === "done").length;
  const sent = conversation?.items.filter((i) => i.type === "user").length ?? 0;
  const isLong = sent >= LONG_CHAT_MESSAGES || (cost?.cents ?? 0) >= LONG_CHAT_CENTS;

  return (
    <div className="space-y-6 p-4">
      {cost && (
        <Section title="Cost so far">
          <p className="text-sm text-foreground">
            <span className="text-lg font-semibold">{formatUsd(cost.cents)}</span>
            {cost.capCents !== null && <span className="text-muted"> of {formatUsd(cost.capCents)} cap</span>}
          </p>
          {cost.capCents !== null && (
            <div
              role="progressbar"
              aria-label="Spending cap used"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.min(100, Math.round((cost.cents / cost.capCents) * 100))}
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-raised"
            >
              <div
                className={cost.cents >= cost.capCents ? "h-full bg-danger" : "h-full bg-accent"}
                style={{ width: `${Math.min(100, (cost.cents / cost.capCents) * 100)}%` }}
              />
            </div>
          )}
          <p className="mt-1.5 text-[11px] text-subtle">At list prices, updated while Baba works.</p>
          {conversation?.sessionId && !conversation.isSample && <CostBreakdownPanel key={conversation.id} conversationId={conversation.id} />}
          {(onContinueFresh || continuingFresh) && (
            <div className="mt-3 rounded-xl border border-border bg-surface-raised p-3">
              <p className="text-xs text-muted">
                {isLong
                  ? "This chat is long: every message makes Claude re-read all of it, so each one costs more. "
                  : "Each message makes Claude re-read the whole chat. "}
                A fresh chat carries on from a short summary (and keeps the files), so it costs less per message.
              </p>
              <button
                type="button"
                onClick={onContinueFresh}
                disabled={continuingFresh}
                className="mt-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-60"
              >
                {continuingFresh ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : <MessageSquarePlus aria-hidden="true" className="size-3.5" />}
                {continuingFresh ? "Summarising…" : "Continue in a fresh chat"}
              </button>
            </div>
          )}
        </Section>
      )}

      {steps.length > 0 && (
        <Section title={`Plan (${done}/${steps.length})`}>
          <ol className="space-y-2.5">
            {groupSteps(steps).map(({ key, step, count }) => (
              <li key={key} className="flex items-start gap-2.5 text-sm">
                <span className="mt-0.5 flex">
                  <StepStatusIcon status={step.status} size="sm" />
                </span>
                <span className={step.status === "pending" ? "text-muted" : "text-foreground"}>
                  {step.label}
                  {count > 1 && <span className="ml-1.5 text-xs text-subtle">×{count}</span>}
                  {step.agent && <span className="block text-[11px] text-subtle">{step.agent}</span>}
                </span>
              </li>
            ))}
          </ol>
        </Section>
      )}

      {files.length > 0 && (
        <Section title="Files created">
          <ul className="space-y-2">
            {files.map((file) => {
              const meta = fileKindMeta[file.kind];
              return (
                <li key={file.id} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised p-2.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <meta.icon aria-hidden="true" className="size-4 shrink-0 text-accent" />
                    <span className="truncate text-sm text-foreground">{file.name}</span>
                  </span>
                  {file.downloadUrl ? (
                    <FileDownloadLink
                      href={file.downloadUrl}
                      name={file.name}
                      aria-label={`Download ${file.name}`}
                      className="flex size-10 shrink-0 items-center justify-center rounded-lg sm:size-8 text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
                      unavailableContent={<span className="shrink-0 text-[11px] text-subtle">Not available</span>}
                    >
                      <Download aria-hidden="true" className="size-4" />
                    </FileDownloadLink>
                  ) : (
                    <button
                      type="button"
                      disabled
                      aria-label={`Download ${file.name} (sample file)`}
                      className="flex size-10 shrink-0 items-center justify-center rounded-lg sm:size-8 text-subtle disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Download aria-hidden="true" className="size-4" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {sources.length > 0 && (
        <Section title="Sources used">
          <ul className="space-y-1.5">
            {sources.map((source) => (
              <li key={source.id} className="truncate rounded-lg border border-border bg-surface-raised px-2.5 py-2 text-sm text-foreground">
                {source.url.replace(/^https?:\/\//, "")}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {tools.length > 0 && (
        <Section title="Tools used">
          <ul className="flex flex-wrap gap-1.5">
            {tools.map((tool) => {
              const meta = toolMeta[tool];
              return (
                <li key={tool} className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 py-1 text-xs text-muted">
                  <meta.icon aria-hidden="true" className="size-3.5" />
                  {meta.label}
                </li>
              );
            })}
          </ul>
        </Section>
      )}
    </div>
  );
}
