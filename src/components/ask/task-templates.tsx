"use client";

import { BookmarkPlus, LayoutTemplate, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { checkTemplate, suggestTemplateTitle, TEMPLATE_PROMPT_MAX, TEMPLATE_TITLE_MAX, type TaskTemplate } from "@/lib/templates";
import { cn } from "@/lib/utils";

async function call<T>(method: "GET" | "POST" | "DELETE", body?: unknown, workspaceId?: string): Promise<T> {
  const url = method === "GET" ? `/api/templates?workspaceId=${encodeURIComponent(workspaceId ?? "")}` : "/api/templates";
  const response = await fetch(url, {
    method,
    cache: "no-store",
    ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => null);
  if (!response) throw new Error("Couldn't reach the server. Check your connection and try again.");
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Something went wrong. Please try again.");
  return data;
}

/** Tells the templates list on the new-chat screen that one was saved. */
const SAVED_EVENT = "baba:template-saved";

/**
 * "Your team's templates" on a new chat: requests saved from earlier chats. Use fills the message box
 * (so it can be changed before sending); the person who saved one, or an owner or admin, can remove it.
 */
export function TaskTemplates({ workspaceId, canManage, onUse }: { workspaceId: string; canManage: boolean; onUse: (prompt: string) => void }) {
  const [templates, setTemplates] = useState<TaskTemplate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      call<{ templates: TaskTemplate[] }>("GET", undefined, workspaceId)
        .then((data) => live && setTemplates(data.templates))
        .catch(() => live && setTemplates([]));
    void load();
    window.addEventListener(SAVED_EVENT, load);
    return () => {
      live = false;
      window.removeEventListener(SAVED_EVENT, load);
    };
  }, [workspaceId]);

  if (!templates?.length) return null;

  async function remove(template: TaskTemplate) {
    if (!window.confirm(`Remove the template "${template.title}" for everyone in this workspace?`)) return;
    setRemoving(template.id);
    setError(null);
    try {
      await call("DELETE", { workspaceId, id: template.id });
      setTemplates((list) => list?.filter((t) => t.id !== template.id) ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove it.");
    } finally {
      setRemoving(null);
    }
  }

  return (
    <section aria-labelledby="templates-title" className="mt-10 w-full">
      <h2 id="templates-title" className="mb-3 text-center text-xs font-semibold uppercase tracking-wide text-subtle">
        Your team&apos;s templates
      </h2>
      {error && (
        <p role="alert" className="mb-2 text-center text-xs text-danger">
          {error}
        </p>
      )}
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {templates.map((template) => (
          <li key={template.id} className="relative">
            <button
              type="button"
              onClick={() => onUse(template.prompt)}
              className="flex h-full w-full flex-col gap-1.5 rounded-card border border-border bg-surface p-4 pr-11 text-left transition-colors hover:border-border-strong hover:bg-surface-raised"
            >
              <span className="mb-1 flex size-8 items-center justify-center rounded-lg bg-accent/15 text-accent">
                <LayoutTemplate aria-hidden="true" className="size-4" />
              </span>
              <span className="text-sm font-semibold text-foreground">{template.title}</span>
              <span className="line-clamp-3 text-xs text-muted">{template.prompt}</span>
              {template.createdByName && <span className="text-[11px] text-subtle">Saved by {template.mine ? "you" : template.createdByName}</span>}
            </button>
            {(template.mine || canManage) && (
              <button
                type="button"
                onClick={() => void remove(template)}
                disabled={removing === template.id}
                aria-label={`Remove the template ${template.title}`}
                className="absolute right-2 top-2 flex size-9 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-50"
              >
                <Trash2 aria-hidden="true" className="size-4" />
              </button>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-center text-xs text-subtle">Picking one puts it in the message box, so you can change it before sending.</p>
    </section>
  );
}

/** The bookmark button under Baba's reply and its small form: save the request that led to it as a template. */
export function SaveTemplate({ workspaceId, request, buttonClassName }: { workspaceId: string; request: string; buttonClassName: string }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const id = useId();
  if (!request.trim()) return null;

  function start() {
    setTitle(suggestTemplateTitle(request));
    setPrompt(request.replace("[Sent automatically by Baba's server]", "").trim().slice(0, TEMPLATE_PROMPT_MAX));
    setError(null);
    setSaved(false);
    setOpen(true);
  }

  async function save() {
    const checked = checkTemplate({ title, prompt });
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await call("POST", { workspaceId, title: checked.title, prompt: checked.prompt });
      setSaved(true);
      setOpen(false);
      window.dispatchEvent(new Event(SAVED_EVENT));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" onClick={open ? () => setOpen(false) : start} aria-expanded={open} aria-label="Save the request as a template" title="Save as a template" className={buttonClassName}>
        <BookmarkPlus aria-hidden="true" className={cn("size-4", saved && "text-success")} />
      </button>
      {saved && !open && (
        <span role="status" className="ml-1 text-xs text-success">
          Saved as a template. It&apos;s on every new chat for your team.
        </span>
      )}
      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="mt-2 w-full max-w-xl basis-full space-y-2 rounded-xl border border-accent/30 bg-surface p-3"
        >
          <p className="text-sm font-medium text-foreground">Save as a template for your team</p>
          <label htmlFor={`${id}-title`} className="block text-xs font-medium text-muted">
            Name
          </label>
          <input
            id={`${id}-title`}
            value={title}
            onChange={(e) => setTitle(e.target.value.slice(0, TEMPLATE_TITLE_MAX))}
            maxLength={TEMPLATE_TITLE_MAX}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
          />
          <label htmlFor={`${id}-prompt`} className="block text-xs font-medium text-muted">
            Request (change anything that should be different each time)
          </label>
          <textarea
            id={`${id}-prompt`}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value.slice(0, TEMPLATE_PROMPT_MAX))}
            rows={4}
            maxLength={TEMPLATE_PROMPT_MAX}
            className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none"
          />
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" loading={busy} loadingText="Saving…">
              Save template
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
