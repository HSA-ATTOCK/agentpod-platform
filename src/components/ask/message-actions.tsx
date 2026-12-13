"use client";

import { SaveTemplate } from "./task-templates";
import { Check, Copy, MessageSquarePlus, Repeat, RotateCcw, Sparkles, ThumbsDown, ThumbsUp } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

// Colours are kept out of the shared shape: cn() only joins classes, so two text colours on one
// button would clash (the pressed thumbs showed grey instead of green / red).
const buttonShape = "flex size-10 items-center sm:size-8 justify-center rounded-lg transition-colors";
const idle = "text-subtle hover:bg-surface-raised hover:text-foreground";
const actionButton = `${buttonShape} ${idle}`;

export type Rating = "up" | "down";
/** `lesson`: what Baba learned from it (Admin → Feedback → Teach Baba), shown under the message. */
export type FeedbackValue = { rating: Rating; note: string; lesson?: string };

export type MessageFeedback = {
  conversationId: string;
  itemId: string;
  /** This person's like or dislike on the message (loaded from the server), if any. */
  value?: FeedbackValue;
  /** Called with what was saved (null = taken away), so the chat remembers it. */
  onSaved: (itemId: string, value: FeedbackValue | null) => void;
  /** The message as text, and what the person asked: only used if the message isn't saved yet. */
  message: string;
  request: string;
};

type MessageActionsProps = {
  /** Text copied by the Copy button. */
  copyText: string;
  onRetry?: () => void;
  /** Like / dislike, saved for the platform admin (Admin → Feedback). Without it the thumbs are hidden. */
  feedback?: MessageFeedback;
  /** Save the request that led to this reply as a workspace template (people who can give tasks). */
  template?: { workspaceId: string; request: string };
  /** "Make it a workflow": opens Workflows with this request filled in to run every week. */
  workflowHref?: string;
  /** Opens the box to leave a comment on this message for the team (and Baba). */
  onComment?: () => void;
  /** Comments already on this message (keeps the actions visible when there are some). */
  commentCount?: number;
};

const NOTE_MAX = 2000;

async function send(feedback: MessageFeedback, rating: Rating | null, note: string): Promise<FeedbackValue | null> {
  const response = await fetch("/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      conversationId: feedback.conversationId,
      itemId: feedback.itemId,
      rating,
      note,
      message: feedback.message.slice(0, 4000),
      request: feedback.request.slice(0, 2000),
    }),
  }).catch(() => null);
  const data = (await response?.json().catch(() => ({}))) as { rating?: Rating | null; note?: string; error?: string } | undefined;
  if (!response?.ok) throw new Error(data?.error ?? "Couldn't save that. Check your connection and try again.");
  return data?.rating ? { rating: data.rating, note: data.note ?? "" } : null;
}

/**
 * Copy / Retry / Like / Dislike under Baba's messages.
 * A like or dislike is saved straight away, and a box opens to say why (optional). Clicking the
 * same thumb again takes it away. Ratings come back after a reload, and the platform admin sees
 * them on Admin → Feedback.
 */
export function MessageActions({ copyText, onRetry, feedback, template, workflowHref, onComment, commentCount = 0 }: MessageActionsProps) {
  const [copied, setCopied] = useState(false);
  // While saving, the click shows straight away; the saved value takes over when it's back
  const [pending, setPending] = useState<{ value: FeedbackValue | null } | null>(null);
  const [boxOpen, setBoxOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thanks, setThanks] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();

  const current = pending ? pending.value : (feedback?.value ?? null);
  const rating = current?.rating ?? null;

  useEffect(() => {
    if (boxOpen) noteRef.current?.focus();
  }, [boxOpen]);

  useEffect(() => {
    if (!thanks) return;
    const timer = setTimeout(() => setThanks(false), 3500);
    return () => clearTimeout(timer);
  }, [thanks]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be blocked by the browser; nothing else to do.
    }
  }

  async function save(next: Rating | null, note: string) {
    if (!feedback) return false;
    setError(null);
    // A lesson already learned from this message stays (it's only shown, never sent)
    const lesson = feedback.value?.lesson;
    setPending({ value: next ? { rating: next, note, ...(lesson ? { lesson } : {}) } : null });
    setBusy(true);
    try {
      const saved = await send(feedback, next, note);
      feedback.onSaved(feedback.itemId, saved && lesson ? { ...saved, lesson } : saved);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that.");
      return false;
    } finally {
      setPending(null);
      setBusy(false);
    }
  }

  async function rate(next: Rating) {
    setThanks(false);
    if (rating === next) {
      // The same thumb again: take it away
      setBoxOpen(false);
      await save(null, "");
      return;
    }
    // A note written for a dislike doesn't fit a like (and the other way round), so it starts empty
    setDraft("");
    setBoxOpen(true);
    await save(next, "");
  }

  async function sendNote() {
    if (!rating) return;
    if (await save(rating, draft.trim())) {
      setBoxOpen(false);
      setThanks(true);
    }
  }

  function openNote() {
    setDraft(current?.note ?? "");
    setThanks(false);
    setBoxOpen(true);
  }

  // Shown on hover on large screens, but stays visible once rated or while the note box is open
  const keepVisible = Boolean(rating) || boxOpen || Boolean(error) || thanks;

  return (
    <div className="space-y-2">
      <div
        className={cn(
          "flex flex-wrap items-center gap-1 transition-opacity",
          !keepVisible && "lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100",
        )}
      >
        <button type="button" onClick={handleCopy} aria-label={copied ? "Copied" : "Copy"} className={actionButton}>
          {copied ? <Check aria-hidden="true" className="size-4 text-success" /> : <Copy aria-hidden="true" className="size-4" />}
        </button>
        {onRetry && (
          <button type="button" onClick={onRetry} aria-label="Retry" className={actionButton}>
            <RotateCcw aria-hidden="true" className="size-4" />
          </button>
        )}
        {workflowHref && (
          <Link href={workflowHref} aria-label="Make it a workflow (run this every week)" title="Make it a workflow" className={actionButton}>
            <Repeat aria-hidden="true" className="size-4" />
          </Link>
        )}
        {onComment && (
          <button type="button" onClick={onComment} aria-label={commentCount ? `Add a comment (${commentCount} so far)` : "Add a comment"} title="Comment" className={actionButton}>
            <MessageSquarePlus aria-hidden="true" className="size-4" />
          </button>
        )}
        {template && <SaveTemplate workspaceId={template.workspaceId} request={template.request} buttonClassName={actionButton} />}
        {feedback && (
          <>
            <button
              type="button"
              onClick={() => void rate("up")}
              disabled={busy}
              aria-label={rating === "up" ? "Helpful (click again to take it away)" : "Helpful"}
              aria-pressed={rating === "up"}
              className={cn(buttonShape, rating === "up" ? "bg-accent/15 text-accent" : idle)}
            >
              <ThumbsUp aria-hidden="true" className={cn("size-4", rating === "up" && "fill-current")} />
            </button>
            <button
              type="button"
              onClick={() => void rate("down")}
              disabled={busy}
              aria-label={rating === "down" ? "Not helpful (click again to take it away)" : "Not helpful"}
              aria-pressed={rating === "down"}
              className={cn(buttonShape, rating === "down" ? "bg-danger/15 text-danger" : idle)}
            >
              <ThumbsDown aria-hidden="true" className={cn("size-4", rating === "down" && "fill-current")} />
            </button>
            {rating && !boxOpen && (
              <button type="button" onClick={openNote} className="ml-1 rounded-lg px-2 py-1 text-xs text-muted transition-colors hover:bg-surface-raised hover:text-foreground">
                {current?.note ? "Edit note" : "Add a note"}
              </button>
            )}
            {thanks && (
              <span role="status" className="ml-1 text-xs text-success">
                Thanks, your note was sent.
              </span>
            )}
          </>
        )}
      </div>

      {current?.lesson && (
        <p className="baba-fade flex max-w-xl items-start gap-1.5 rounded-lg border border-accent/25 bg-accent/5 px-2.5 py-1.5 text-xs text-foreground">
          <Sparkles aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-accent" />
          <span>
            <span className="font-semibold">Baba learned from your feedback: </span>
            {current.lesson}
          </span>
        </p>
      )}

      {feedback && boxOpen && rating && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendNote();
          }}
          className={cn("max-w-xl rounded-xl border bg-surface p-3", rating === "down" ? "border-danger/30" : "border-accent/30")}
        >
          <label htmlFor={noteId} className="text-sm font-medium text-foreground">
            {rating === "down" ? "What didn't you like?" : "What did you like?"} <span className="font-normal text-subtle">(optional)</span>
          </label>
          <textarea
            ref={noteRef}
            id={noteId}
            value={draft}
            onChange={(e) => setDraft(e.target.value.slice(0, NOTE_MAX))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void sendNote();
              }
              if (e.key === "Escape") setBoxOpen(false);
            }}
            rows={3}
            maxLength={NOTE_MAX}
            placeholder={rating === "down" ? "For example: the price was wrong, or it didn't do what I asked." : "For example: the tone was just right."}
            className="mt-2 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-subtle focus:border-accent focus:outline-none"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-subtle">The Baba team reads every note.</p>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setBoxOpen(false)} className="rounded-lg px-3 py-1.5 text-sm text-muted transition-colors hover:bg-surface-raised hover:text-foreground">
                Not now
              </button>
              <button
                type="submit"
                disabled={busy || !draft.trim()}
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:opacity-50"
              >
                {busy ? "Sending…" : "Send"}
              </button>
            </div>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
