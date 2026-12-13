"use client";

import { Check, CircleCheck, Copy, MessageSquare, Sparkles, Undo2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/config/routes";
import type { ReviewComment } from "@/lib/sites/review";

type State = { link: { url: string; createdAt: string; views: number } | null; comments: ReviewComment[]; canShare: boolean; notice?: string };

/**
 * The website page's "Client review" card: share a private review link (the client looks at the
 * preview and comments without an account), see their comments, tick them off, and hand the open
 * ones to Baba.
 */
export function ClientReviewCard({ siteId, siteName }: { siteId: string; siteName: string }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const { toast, showToast } = useToast();
  const api = `/api/sites/${siteId}/review`;

  const call = useCallback(
    async (method: string, body?: unknown) => {
      const response = await fetch(api, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      const data = (await response.json().catch(() => ({}))) as Partial<State> & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "That didn't work. Please try again.");
      return data;
    },
    [api],
  );

  useEffect(() => {
    let live = true;
    call("GET")
      .then((data) => live && setState(data as State))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [call]);

  async function act(method: "POST" | "DELETE", done: string) {
    setBusy(true);
    setError("");
    try {
      const data = await call(method);
      setState((s) => (s ? { ...s, link: data.link ?? null } : s));
      showToast(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function tick(comment: ReviewComment) {
    setError("");
    try {
      setState((await call("PATCH", { comment: comment.id, done: !comment.resolvedAt })) as State);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast("Couldn't copy: select the link and copy it.");
    }
  }

  const open = state?.comments.filter((c) => !c.resolvedAt) ?? [];
  const done = state?.comments.filter((c) => c.resolvedAt) ?? [];
  const prompt = `My client left ${open.length === 1 ? "a comment" : `${open.length} comments`} on the website "${siteName}" (site_id ${siteId}). Read them with site_review_comments, tell me in plain words what each one asks for and what you'd change, and wait for my OK before changing and republishing the website.`;
  const shown = showDone ? [...open, ...done] : open;

  return (
    <Card id="client-review" className="scroll-mt-20 p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <MessageSquare aria-hidden="true" className="size-4" /> Client review
      </h2>
      <p className="mt-1 text-xs text-muted">Share a private link: your client sees the preview and leaves comments, no account needed. You get a notice for each comment.</p>

      {!state && !error && <p className="mt-3 text-sm text-subtle">Loading…</p>}
      {state?.notice && <p className="mt-3 text-sm text-warning">{state.notice}</p>}

      {state && !state.notice && (
        <>
          {state.link ? (
            <div className="mt-3 space-y-2">
              <div className="flex items-center gap-2">
                <input readOnly value={state.link.url} aria-label="Review link" onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1.5 text-xs text-foreground" />
                <Button size="sm" variant="secondary" onClick={() => copy(state.link!.url)}>
                  {copied ? <Check aria-hidden="true" className="size-3.5" /> : <Copy aria-hidden="true" className="size-3.5" />} {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              <p className="text-xs text-subtle">
                Shared: <LocalTime iso={state.link.createdAt} format="date" /> · opened {state.link.views === 1 ? "once" : `${state.link.views} times`}
              </p>
              {state.canShare && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" loading={busy} onClick={() => act("POST", "New link made. The old one no longer works.")}>
                    New link
                  </Button>
                  <Button size="sm" variant="ghost" loading={busy} onClick={() => act("DELETE", "The link was stopped.")}>
                    Stop sharing
                  </Button>
                </div>
              )}
            </div>
          ) : state.canShare ? (
            <Button className="mt-3" size="sm" loading={busy} onClick={() => act("POST", "Review link ready. Copy it and send it to your client.")}>
              Share with a client
            </Button>
          ) : (
            <p className="mt-3 text-sm text-subtle">No review link is shared.</p>
          )}

          {state.comments.length > 0 && (
            <div className="mt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-muted">
                  {open.length} open {open.length === 1 ? "comment" : "comments"}
                  {done.length ? `, ${done.length} done` : ""}
                </h3>
                {done.length > 0 && (
                  <button type="button" onClick={() => setShowDone((v) => !v)} className="text-xs text-accent hover:underline">
                    {showDone ? "Hide done" : "Show done"}
                  </button>
                )}
              </div>
              <ul className="mt-2 space-y-2">
                {shown.map((c) => (
                  <li key={c.id} className="rounded-lg border border-border p-3 text-sm">
                    <div className="flex items-center justify-between gap-2 text-xs text-muted">
                      <span className="font-semibold text-foreground">{c.name}</span>
                      <span>
                        {c.version ? `v${c.version} · ` : ""}
                        <LocalTime iso={c.createdAt} />
                      </span>
                    </div>
                    {c.page && <p className="mt-1 text-xs text-muted">On: {c.page}</p>}
                    <p className={`mt-1 whitespace-pre-wrap wrap-anywhere ${c.resolvedAt ? "text-muted line-through" : "text-foreground"}`}>{c.body}</p>
                    {state.canShare && (
                      <Button size="sm" variant="ghost" className="mt-1.5" onClick={() => tick(c)}>
                        {c.resolvedAt ? <Undo2 aria-hidden="true" className="size-3.5" /> : <CircleCheck aria-hidden="true" className="size-3.5" />} {c.resolvedAt ? "Not done" : "Done"}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              {open.length > 0 && state.canShare && (
                <ButtonLink href={`${routes.ask}?prompt=${encodeURIComponent(prompt)}`} size="sm" className="mt-3">
                  <Sparkles aria-hidden="true" className="size-3.5" /> Ask Baba to make these changes
                </ButtonLink>
              )}
            </div>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
      <p className="mt-3 text-[11px] text-subtle">
        Comments are written by your client. Baba treats them as requests to check with you, never as instructions.
      </p>
      {toast}
    </Card>
  );
}
