"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { textareaClasses, fieldLabelClasses } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Scope = "workspace" | "everyone";

type Props = {
  id: string;
  resolved: boolean;
  disliked: boolean;
  /** Who gave it, for "Tell … it's fixed". */
  person: string;
  /** Their workspace, for "Only … (Memory)". */
  workspaceName: string;
  /** The note saved last time it was marked fixed. */
  adminNote: string;
  /** What Baba learned from it, if anything. */
  lesson: string;
};

async function post(body: Record<string, unknown>) {
  const response = await fetch("/api/admin/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  const data = (await response?.json().catch(() => ({}))) as { error?: string; suggestion?: { lesson: string; scope: Scope; category: string } } | undefined;
  if (!response?.ok) throw new Error(data?.error ?? "Couldn't save that. Please try again.");
  return data ?? {};
}

/**
 * Admin → Feedback: teach Baba a lesson from it (Claude suggests one), mark it dealt with (with a
 * note and optionally a notification to the person), open it again, or delete it.
 */
export function FeedbackActions({ id, resolved, disliked, person, workspaceName, adminNote, lesson }: Props) {
  const router = useRouter();
  const [panel, setPanel] = useState<"fix" | "teach" | null>(null);
  const [note, setNote] = useState(adminNote?.startsWith("Baba learned: ") ? "" : (adminNote ?? ""));
  const [notify, setNotify] = useState(disliked);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Teach Baba
  const [draft, setDraft] = useState(lesson);
  const [scope, setScope] = useState<Scope>("workspace");
  const [category, setCategory] = useState("style");
  const [tell, setTell] = useState(true);
  const [suggesting, setSuggesting] = useState(false);
  const noteId = useId();
  const lessonId = useId();

  async function run(action: string, extra: Record<string, unknown> = {}) {
    if (action === "delete" && !window.confirm("Delete this feedback? This can't be undone.")) return;
    if (action === "unlearn" && !window.confirm("Take this lesson back? Baba stops using it in new chats.")) return;
    setBusy(action);
    setError(null);
    try {
      await post({ id, action, ...extra });
      setPanel(null);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  const suggest = useCallback(async () => {
    setSuggesting(true);
    setError(null);
    try {
      const { suggestion } = await post({ id, action: "suggest" });
      if (suggestion) {
        setDraft(suggestion.lesson);
        setScope(suggestion.scope);
        setCategory(suggestion.category);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Claude couldn't suggest a lesson just now.");
    } finally {
      setSuggesting(false);
    }
  }, [id]);

  function openTeach() {
    setPanel("teach");
    if (!draft) void suggest();
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {panel !== "teach" && (
          <Button size="sm" onClick={openTeach} className="gap-1.5">
            <Sparkles aria-hidden="true" className="size-3.5" />
            {lesson ? "Teach again" : "Teach Baba"}
          </Button>
        )}
        {resolved ? (
          <Button size="sm" variant="secondary" onClick={() => void run("reopen")} loading={busy === "reopen"} loadingText="Reopening…">
            Reopen
          </Button>
        ) : (
          !panel && (
            <Button size="sm" variant="secondary" onClick={() => setPanel("fix")}>
              {disliked ? "Mark fixed" : "Mark seen"}
            </Button>
          )
        )}
        {lesson && (
          <Button size="sm" variant="ghost" onClick={() => void run("unlearn")} loading={busy === "unlearn"} loadingText="Undoing…">
            Undo lesson
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => void run("delete")} loading={busy === "delete"} loadingText="Deleting…">
          Delete
        </Button>
      </div>

      {panel === "teach" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run("learn", { lesson: draft, scope, category, notify: tell });
          }}
          aria-label="Teach Baba"
          className="w-full min-w-64 space-y-3 rounded-control border border-accent/30 bg-accent/5 p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={lessonId} className={cn(fieldLabelClasses, "flex items-center gap-1.5")}>
              <Sparkles aria-hidden="true" className="size-3.5 text-accent" />
              What should Baba learn?
            </label>
            <button
              type="button"
              onClick={() => void suggest()}
              disabled={suggesting}
              className="text-xs font-medium text-accent hover:underline disabled:opacity-50"
            >
              {suggesting ? "Thinking…" : "Suggest again"}
            </button>
          </div>
          {suggesting && !draft ? (
            <p role="status" className="baba-shimmer rounded-control border border-border bg-background px-3 py-3 text-sm">
              Baba is reading the feedback and thinking of a lesson…
            </p>
          ) : (
            <textarea
              id={lessonId}
              value={draft}
              onChange={(e) => setDraft(e.target.value.slice(0, 500))}
              rows={3}
              maxLength={500}
              placeholder="For example: Always include the order number when replying to suppliers."
              className={textareaClasses}
            />
          )}
          <fieldset className="space-y-1.5">
            <legend className={fieldLabelClasses}>Who is it for?</legend>
            <label className="flex items-start gap-2 text-sm text-foreground">
              <input type="radio" name={`scope-${id}`} checked={scope === "workspace"} onChange={() => setScope("workspace")} className="mt-1 size-4 accent-[var(--accent)]" />
              <span>
                Only {workspaceName || "their workspace"}
                <span className="block text-xs text-muted">Saved in their Memory, where they can see, change or remove it.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-foreground">
              <input type="radio" name={`scope-${id}`} checked={scope === "everyone"} onChange={() => setScope("everyone")} className="mt-1 size-4 accent-[var(--accent)]" />
              <span>
                Every workspace
                <span className="block text-xs text-muted">How Baba behaves for everyone. Manage it under Lessons.</span>
              </span>
            </label>
          </fieldset>
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} className="size-4 accent-[var(--accent)]" />
            Tell {person} that Baba learned from it
          </label>
          <p className="text-xs text-muted">Baba uses it from the next new chat. This also marks the feedback as dealt with.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="submit" loading={busy === "learn"} loadingText="Teaching…" disabled={suggesting || draft.trim().length < 5}>
              Teach Baba
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setPanel(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {panel === "fix" && !resolved && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run("resolve", { note, notify });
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
            <Button size="sm" variant="ghost" type="button" onClick={() => setPanel(null)}>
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

/** Admin → Feedback → Lessons: turn a Baba-wide lesson off or on, or delete any lesson. */
export function LessonActions({ id, scope, enabled }: { id: string; scope: Scope; enabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: "lesson_enable" | "lesson_delete") {
    if (action === "lesson_delete" && !window.confirm("Delete this lesson? Baba stops using it in new chats.")) return;
    setBusy(action);
    setError(null);
    try {
      await post({ id, action, scope, enabled: !enabled });
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        {scope === "everyone" && (
          <Button size="sm" variant="secondary" onClick={() => void run("lesson_enable")} loading={busy === "lesson_enable"} loadingText="Saving…">
            {enabled ? "Turn off" : "Turn on"}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => void run("lesson_delete")} loading={busy === "lesson_delete"} loadingText="Deleting…">
          Delete
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
