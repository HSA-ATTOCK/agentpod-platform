"use client";

import { ArrowRight, FileText, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import type { MouseEvent } from "react";
import { chatHref, openChat } from "@/lib/chat/open-chat";
import type { ChatItem } from "@/types/chat";
import { Clamped } from "./clamped";

type HandoverItem = Extract<ChatItem, { type: "handover" }>;

/**
 * "Continue in a fresh chat": the summary the new chat starts from (top of the new chat), or the
 * link to the new chat (end of the old one).
 */
export function HandoverCard({ item, started }: { item: HandoverItem; started?: boolean }) {
  const router = useRouter();
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return; // a new tab
    event.preventDefault();
    openChat(router.push, item.otherId);
  };
  const link = (
    <a href={chatHref(item.otherId)} onClick={open} className="font-medium text-accent underline-offset-2 hover:underline">
      {item.otherTitle}
    </a>
  );

  if (item.direction === "out") {
    return (
      <div className="flex items-center gap-3 text-xs text-muted">
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
        <span className="flex min-w-0 items-center gap-1.5 text-center">
          <ArrowRight aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="min-w-0">Continued in a fresh chat: {link}</span>
        </span>
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </div>
    );
  }

  return (
    <section aria-label="Where this chat starts from" className="rounded-card border border-border bg-surface p-4">
      <p className="flex items-start gap-2 text-sm text-foreground">
        <Sparkles aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
        <span>
          Continued from {link}. Baba starts from {item.summarised === false ? "the end of that chat" : "this summary"} instead of re-reading it all, so each
          message costs less.
        </span>
      </p>
      {item.summary && (
        <Clamped maxHeight={160} fadeClassName="from-surface" label="summary" className="mt-3">
          <p className="whitespace-pre-wrap rounded-xl border border-border bg-surface-raised p-3 text-xs leading-relaxed text-muted">{item.summary}</p>
        </Clamped>
      )}
      {item.files && item.files.length > 0 && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-muted">
          <FileText aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>
            Baba can still use {item.files.length === 1 ? "the file" : `the ${item.files.length} files`} it made there: {item.files.slice(0, 8).join(", ")}
            {item.files.length > 8 ? ` and ${item.files.length - 8} more` : ""}.
          </span>
        </p>
      )}
      {!started && <p className="mt-3 text-xs text-subtle">Send your next message below to carry on. You can pick the model under the message box first.</p>}
    </section>
  );
}
