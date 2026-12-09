"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { textareaClasses, fieldLabelClasses } from "@/components/ui/input";

type Props = {
  id: string;
  resolved: boolean;
  disliked: boolean;
  /** Who gave it, for "Tell … it's fixed". */
  person: string;
  /** The note saved last time it was marked fixed. */
  adminNote: string;
};

/**
 * Admin → Feedback: mark one like or dislike as dealt with (with a note on what was done, and
 * optionally a notification to the person), open it again, or delete it.
 */
export function FeedbackActions({ id, resolved, disliked, person, adminNote }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(adminNote);
  const [notify, setNotify] = useState(disliked);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const noteId = useId();

  async function run(action: "resolve" | "reopen" | "delete") {
    if (action === "delete" && !window.confirm("Delete this feedback? This can't be undone.")) return;
    setBusy(action);
    setError(null);
    const response = await fetch("/api/admin/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action, note, notify }),
    }).catch(() => null);
    setBusy(null);
    if (!response?.ok) {
      const data = (await response?.json().catch(() => ({}))) as { error?: string } | undefined;
      setError(data?.error ?? "Couldn't save that. Please try again.");
      return;
    }
    setOpen(false);
    router.refresh();
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {resolved ? (
          <Button size="sm" variant="secondary" onClick={() => void run("reopen")} loading={busy === "reopen"} loadingText="Reopening…">
            Reopen
          </Button>
        ) : (
          !open && (
            <Button size="sm" onClick={() => setOpen(true)}>
              {disliked ? "Mark fixed" : "Mark seen"}
            </Button>
          )
        )}
        <Button size="sm" variant="ghost" onClick={() => void run("delete")} loading={busy === "delete"} loadingText="Deleting…">
          Delete
        </Button>
      </div>

      {open && !resolved && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run("resolve");
          }}
          className="w-full min-w-64 space-y-2 rounded-control border border-border bg-background p-3"
        >
          <label htmlFor={noteId} className={fieldLabelClasses}>
            {disliked ? "What did you fix or change?" : "Anything to say back?"} <span className="font-normal text-subtle">(optional)</span>
          </label>
          <textarea
            id={noteId}
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, 2000))}
            rows={3}
            maxLength={2000}
            placeholder={disliked ? "For example: Baba now checks prices against your menu before answering." : "For example: Thanks, glad it helped!"}
            className={textareaClasses}
          />
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="size-4 accent-[var(--accent)]" />
            Tell {person} {disliked ? "it's fixed" : "you saw it"} (notification with your note)
          </label>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="submit" loading={busy === "resolve"} loadingText="Saving…">
              Save
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setOpen(false)}>
              Cancel
            </Button>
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
