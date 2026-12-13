"use client";

import { MessageSquare, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { LocalTime } from "@/components/ui/local-time";
import { checkComment, COMMENT_MAX, type MessageComment } from "@/lib/chat/comments";

async function call<T>(method: "POST" | "DELETE", body: unknown): Promise<T> {
  const response = await fetch("/api/baba/comments", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (!response) throw new Error("Couldn't reach the server. Check your connection and try again.");
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Something went wrong. Please try again.");
  return data;
}

/** Loads a chat's comments; `reload` after adding or removing one, or after a message was sent. */
export function useChatComments(workspaceId: string, conversationId: string | undefined, refreshKey: unknown) {
  const [comments, setComments] = useState<MessageComment[]>([]);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!conversationId) return;
    let live = true;
    fetch(`/api/baba/comments?workspaceId=${encodeURIComponent(workspaceId)}&conversationId=${encodeURIComponent(conversationId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { comments: [] }))
      .then((data: { comments?: MessageComment[] }) => live && setComments(data.comments ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [workspaceId, conversationId, refreshKey, n]);
  return { comments: conversationId ? comments : [], reload: () => setN((x) => x + 1) };
}

type Props = {
  workspaceId: string;
  conversationId: string;
  itemId: string;
  comments: MessageComment[];
  canWrite: boolean;
  canManage: boolean;
  /** The box for a new comment is open (the comment button under the message opens it). */
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
};

/** Teammates' comments under one of Baba's messages, and the box to add one. */
export function MessageComments({ workspaceId, conversationId, itemId, comments, canWrite, canManage, open, onClose, onChanged }: Props) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  useEffect(() => {
    if (open) boxRef.current?.focus();
  }, [open]);

  if (!comments.length && !open) return null;

  async function add() {
    const checked = checkComment(draft);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await call("POST", { workspaceId, conversationId, itemId, body: checked.body });
      setDraft("");
      onClose();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the comment.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(comment: MessageComment) {
    if (!window.confirm("Remove this comment?")) return;
    try {
      await call("DELETE", { workspaceId, id: comment.id });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove it.");
    }
  }

  return (
    <div className="mt-2 max-w-xl space-y-2">
      {comments.length > 0 && (
        <ul aria-label="Comments" className="space-y-1.5">
          {comments.map((c) => (
            <li key={c.id} className="flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
              <MessageSquare aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-subtle" />
              <div className="min-w-0 flex-1">
                <p className="whitespace-pre-wrap break-words text-foreground">{c.body}</p>
                <p className="mt-0.5 text-xs text-subtle">
                  {c.mine ? "You" : (c.author ?? "A teammate")} · <LocalTime iso={c.createdAt} /> ·{" "}
                  {c.sentAt ? "Baba has seen it" : "Goes to Baba with the next message"}
                </p>
              </div>
              {canWrite && (c.mine || canManage) && (
                <button
                  type="button"
                  onClick={() => void remove(c)}
                  aria-label="Remove this comment"
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-danger/10 hover:text-danger"
                >
                  <Trash2 aria-hidden="true" className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
          className="rounded-xl border border-accent/30 bg-surface p-3"
        >
          <label htmlFor={id} className="text-sm font-medium text-foreground">
            Comment for your team and Baba
          </label>
          <textarea
            ref={boxRef}
            id={id}
            value={draft}
            onChange={(e) => setDraft(e.target.value.slice(0, COMMENT_MAX))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void add();
              }
              if (e.key === "Escape") onClose();
            }}
            rows={2}
            maxLength={COMMENT_MAX}
            placeholder="For example: change this heading to “Fresh bread daily”."
            className="mt-2 w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-subtle focus:border-accent focus:outline-none"
          />
          {error && (
            <p role="alert" className="mt-1 text-xs text-danger">
              {error}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-subtle">Everyone in the chat sees it. Baba reads it with the next message sent here.</p>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" size="sm" loading={busy} loadingText="Saving…">
                Comment
              </Button>
            </div>
          </div>
        </form>
      )}
      {!open && error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
