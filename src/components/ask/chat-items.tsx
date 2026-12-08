"use client";

import { ChevronDown, CircleAlert, Download, FileText, Pencil, RotateCw } from "lucide-react";
import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { checkFileDownload, FileDownloadLink, useFileUnavailable } from "@/components/ui/file-download-link";
import { fileKindMeta } from "@/lib/chat-meta";
import { cn } from "@/lib/utils";
import { groupSteps } from "@/lib/chat/steps";
import type { AnswerBlock, ChatItem, ChatSource } from "@/types/chat";
import { Clamped } from "./clamped";
import { StepStatusIcon } from "./step-status-icon";

type ItemOf<T extends ChatItem["type"]> = Extract<ChatItem, { type: T }>;

/** The user's message, on the right. */
export function UserMessage({ item, onEdit }: { item: ItemOf<"user">; onEdit?: () => void }) {
  return (
    <div data-from="me" className="group flex w-full items-start justify-end gap-1">
      {onEdit && (
        <button
          type="button"
          onClick={onEdit}
          aria-label="Edit this message"
          title="Edit and send again"
          className="mt-2 rounded-lg p-1.5 text-subtle transition-colors hover:bg-surface-raised hover:text-foreground lg:opacity-0 lg:group-hover:opacity-100 lg:focus:opacity-100"
        >
          <Pencil aria-hidden="true" className="size-4" />
        </button>
      )}
      <div className="flex max-w-[85%] flex-col gap-2 rounded-card border border-border bg-surface-raised p-4 sm:max-w-2xl">
        {item.attachments.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Attached files">
            {item.attachments.map((file) => (
              <li
                key={file.id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-foreground"
              >
                <FileText aria-hidden="true" className="size-3.5 text-accent" />
                {file.name}
              </li>
            ))}
          </ul>
        )}
        {/* A long brief shows its start; the rest opens with Show more */}
        <Clamped maxHeight={168} label="message">
          <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-foreground">{item.text}</p>
        </Clamped>
      </div>
    </div>
  );
}

/** How many of the latest steps a running task shows before "Show all steps". */
const LATEST_STEPS = 4;

/**
 * "Working on it" block with live steps. While it runs it shows the latest few; once the task has
 * finished it folds up to its title, and "Show steps" opens the full list.
 */
export function ProgressBlock({ item }: { item: ItemOf<"progress"> }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const listId = useId();
  const done = item.steps.filter((s) => s.status === "done").length;
  const running = item.title === "Working on it";
  const rows = groupSteps(item.steps);
  const hasDetails = rows.some((r) => r.details.length > 0);
  // Running: the latest few steps; finished: folded up (unless opened)
  const expanded = open ?? false;
  const shown = expanded ? rows : running ? rows.slice(-LATEST_STEPS) : [];
  const hiddenCount = rows.length - shown.length;
  const failed = item.steps.filter((s) => s.status === "failed").length;

  return (
    <div className="rounded-card border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-foreground">{item.title}</span>
          <Badge tone="accent" className="text-[11px]">
            {done} of {item.steps.length} done
          </Badge>
          {failed > 0 && !running && <span className="text-[11px] text-subtle">{failed} couldn&apos;t be done</span>}
        </div>
        <div className="flex items-center gap-1">
          {expanded && hasDetails && (
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              aria-pressed={showDetails}
              className="rounded-md px-1 py-1 text-xs text-muted transition-colors hover:text-foreground"
            >
              {showDetails ? "Hide details" : "Details"}
            </button>
          )}
          {rows.length > shown.length || expanded ? (
            <button
              type="button"
              onClick={() => setOpen(!expanded)}
              aria-expanded={expanded}
              aria-controls={listId}
              className="flex items-center gap-1 rounded-md px-1 py-1 text-xs text-muted transition-colors hover:text-foreground"
            >
              {expanded ? "Show less" : running ? `Show all ${item.steps.length} steps` : "Show steps"}
              <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform", expanded && "rotate-180")} />
            </button>
          ) : null}
        </div>
      </div>
      {shown.length > 0 && (
        <ol id={listId} className="mt-4 space-y-2.5">
          {!expanded && hiddenCount > 0 && (
            <li className="pl-7 text-xs text-subtle">
              {hiddenCount} earlier step{hiddenCount === 1 ? "" : "s"}
            </li>
          )}
          {shown.map(({ key, step, count, details }) => (
            <li key={key}>
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex">
                  <StepStatusIcon status={step.status} />
                </span>
                <span className={cn("text-sm", step.status === "pending" ? "text-muted" : "text-foreground")}>
                  {step.label}
                  {count > 1 && <span className="ml-1.5 text-xs text-subtle">×{count}</span>}
                  {step.agent && (
                    <span className="ml-2 inline-flex rounded-full border border-border bg-surface-raised px-2 py-0.5 align-middle text-[11px] text-subtle">
                      {step.agent}
                    </span>
                  )}
                </span>
              </div>
              {showDetails && expanded && details.length > 0 && (
                <p className="mt-1 whitespace-pre-line break-words pl-7 text-xs text-muted">{details.slice(-3).join("\n")}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function SourceCard({ source }: { source: ChatSource }) {
  return (
    <li className="flex max-w-52 min-w-0 items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2">
      <span
        aria-hidden="true"
        className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent/15 text-xs font-semibold text-accent"
      >
        {source.title[0]}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-xs font-medium text-foreground">{source.title}</span>
        <span className="block truncate text-[11px] text-subtle">{source.domain}</span>
      </span>
    </li>
  );
}

/** Row of web sources Baba used. */
export function SourcesRow({ item }: { item: ItemOf<"sources"> }) {
  const more = item.totalCount - item.sources.length;
  return (
    <ul className="flex flex-wrap items-center gap-2" aria-label={`${item.totalCount} sources`}>
      {item.sources.map((source) => (
        <SourceCard key={source.id} source={source} />
      ))}
      {more > 0 && (
        <li className="rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs text-muted">+{more} more</li>
      )}
    </ul>
  );
}

function AnswerBlockView({ block }: { block: AnswerBlock }) {
  switch (block.type) {
    case "paragraph":
      return <p className="text-sm leading-relaxed text-foreground">{block.text}</p>;
    case "heading":
      return <h3 className="pt-1 text-base font-semibold text-foreground">{block.text}</h3>;
    case "list":
      return (
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted marker:text-subtle">
          {block.items.map((li, index) => (
            <li key={index}>
              {li.lead && <strong className="font-semibold text-foreground">{li.lead} </strong>}
              {li.text}
            </li>
          ))}
        </ul>
      );
    case "table":
      return (
        <div className="relative overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-subtle">
                {block.columns.map((column) => (
                  <th key={column} scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className={rowIndex === block.highlightRowIndex ? "bg-accent/10" : undefined}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className={cn(
                        "px-3 py-2.5 text-foreground",
                        cellIndex === 0 && "whitespace-nowrap font-medium",
                        cellIndex === 0 && rowIndex === block.highlightRowIndex && "text-accent",
                      )}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** Baba's written answer: paragraphs, headings, lists and tables. */
export function AnswerView({ item }: { item: ItemOf<"answer"> }) {
  return (
    <div className="space-y-3">
      {item.blocks.map((block, index) => (
        <AnswerBlockView key={index} block={block} />
      ))}
    </div>
  );
}

/** A file Baba created. Downloads aren't possible until Baba is connected. */
export function FileCard({ item }: { item: ItemOf<"file"> }) {
  const meta = fileKindMeta[item.file.kind];
  const url = item.file.downloadUrl;
  const unavailable = useFileUnavailable(url);
  const [previewFailed, setPreviewFailed] = useState(false);
  function onPreviewError() {
    if (previewFailed || !url) return;
    setPreviewFailed(true);
    void checkFileDownload(url);
  }
  const downloadClasses =
    "inline-flex h-10 items-center gap-1.5 rounded-control bg-accent px-3 text-xs font-semibold text-accent-foreground transition-colors hover:bg-accent-hover";
  return (
    <div className="rounded-card border border-border bg-surface-raised p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
            <meta.icon aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-foreground">{item.file.name}</p>
            <p className="text-xs text-muted">
              {meta.label} · {item.file.sizeLabel}
            </p>
          </div>
        </div>
        {url ? (
          <FileDownloadLink
            href={url}
            name={item.file.name}
            className={downloadClasses}
            unavailableContent={<span className="text-xs text-subtle">Not available</span>}
          >
            <Download aria-hidden="true" className="size-4" />
            Download
          </FileDownloadLink>
        ) : (
          <button type="button" disabled className="h-10 rounded-control bg-accent px-3 text-xs font-semibold text-accent-foreground disabled:cursor-not-allowed disabled:opacity-50">
            Download
          </button>
        )}
      </div>
      {item.file.kind === "image" && url && !unavailable && !previewFailed && (
        <a href={`${url}&inline=1`} target="_blank" rel="noopener noreferrer" className="mt-3 block overflow-hidden rounded-lg border border-border bg-background" aria-label={`Open ${item.file.name} full size`}>
          {/* A private file from our own API (signed-in only), so next/image's optimizer can't fetch it */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`${url}&inline=1`}
            alt={item.file.name}
            loading="lazy"
            className="max-h-96 w-full object-cover object-top"
            // The picture couldn't load: find out why (and say so) instead of showing a broken image.
            // The ref catches a picture that failed before the page finished loading (onError missed it).
            ref={(img) => {
              if (img?.complete && img.naturalWidth === 0) onPreviewError();
            }}
            onError={onPreviewError}
          />
        </a>
      )}
      {unavailable && <p className="mt-2 text-xs text-muted">{unavailable}</p>}
      {!url && <p className="mt-2 text-[11px] text-subtle">Sample file — not downloadable.</p>}
    </div>
  );
}

/** Baba reporting a problem, with an optional fix-it button (or Continue, when a task stopped on it). */
export function ErrorMessage({ item, onContinue }: { item: ItemOf<"error">; onContinue?: () => void }) {
  return (
    <div role="alert" className="relative overflow-hidden rounded-card border border-danger/30 bg-danger/10 p-4">
      <div aria-hidden="true" className="absolute inset-y-0 left-0 w-1 bg-danger" />
      <div className="flex flex-wrap items-center justify-between gap-3 pl-2">
        <div className="flex min-w-0 items-start gap-2.5">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger" />
          <p className="text-sm text-foreground">{item.text}</p>
        </div>
        {item.action ? (
          <ButtonLink href={item.action.href} variant="secondary" size="sm">
            {item.action.label}
          </ButtonLink>
        ) : onContinue ? (
          <Button variant="secondary" size="sm" onClick={onContinue}>
            <RotateCw aria-hidden="true" className="size-3.5" />
            Continue
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** A plain text reply from Baba. */
export function TextReply({ item }: { item: ItemOf<"text"> }) {
  return <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-foreground">{item.text}</p>;
}

/** "Baba is thinking…" with three bouncing dots. */
export function ThinkingIndicator() {
  return (
    <div role="status" className="flex items-center gap-1.5 py-1.5 text-sm text-muted">
      <span>Baba is thinking</span>
      <span aria-hidden="true" className="inline-flex items-center gap-1">
        <span className="size-1.5 animate-bounce rounded-full bg-accent" />
        <span className="size-1.5 animate-bounce rounded-full bg-accent [animation-delay:150ms]" />
        <span className="size-1.5 animate-bounce rounded-full bg-accent [animation-delay:300ms]" />
      </span>
    </div>
  );
}
