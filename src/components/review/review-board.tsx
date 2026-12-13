"use client";

import { CircleCheck, ExternalLink, MessageSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import type { ReviewComment } from "@/lib/sites/review";

/**
 * The client's side of a review link: the website preview on the left (on top on a phone) and the
 * comments on the right. The client's name is remembered in this browser only, for the next comment.
 */
export function ReviewBoard({ token, siteName, previewUrl, version, initialComments }: { token: string; siteName: string; previewUrl: string; version: number | null; initialComments: ReviewComment[] }) {
  const [comments, setComments] = useState(initialComments);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [page, setPage] = useState("");
  const [trap, setTrap] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  // The name used last time on this device (read after the first paint, so server and browser agree)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("baba.review.name");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one read of browser storage after the first render
      if (saved) setName((current) => current || saved);
    } catch {
      // private browsing: fine
    }
  }, []);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSent(false);
    try {
      const response = await fetch(`/api/review/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, body, page, website: trap }),
      });
      const data = (await response.json().catch(() => ({}))) as { comment?: ReviewComment; error?: string };
      if (!response.ok || !data.comment) {
        setError(data.error ?? "Your comment couldn't be sent. Please try again.");
        return;
      }
      if (data.comment.id) setComments((list) => [...list, data.comment!]);
      setBody("");
      setPage("");
      setSent(true);
      try {
        window.localStorage.setItem("baba.review.name", name.trim());
      } catch {
        // private browsing: fine
      }
    } catch {
      setError("You seem to be offline. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section aria-label={`Preview of ${siteName}`} className="flex min-h-[60vh] flex-1 flex-col bg-surface-hover p-2 lg:min-h-0">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
          <h1 className="text-sm font-semibold text-foreground">
            {siteName}
            {version ? <span className="ml-2 text-xs font-normal text-muted">version {version}</span> : null}
          </h1>
          <a href={previewUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
            Open in a new tab <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        </div>
        <iframe title={`Preview of ${siteName}`} src={previewUrl} referrerPolicy="no-referrer" className="min-h-[60vh] w-full flex-1 rounded-lg border border-border bg-white lg:min-h-0" />
      </section>

      <aside className="flex w-full shrink-0 flex-col border-t border-border lg:w-96 lg:border-t-0 lg:border-l">
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <MessageSquare aria-hidden="true" className="size-4" /> Your comments
          </h2>
          <p className="mt-1 text-xs text-muted">Look around the website and tell us what you&apos;d like changed. The team sees each comment straight away.</p>
          {comments.length ? (
            <ul className="mt-3 space-y-2">
              {comments.map((c) => (
                <li key={c.id} className="rounded-lg border border-border bg-surface p-3 text-sm">
                  <div className="flex items-center justify-between gap-2 text-xs text-muted">
                    <span className="font-semibold text-foreground">{c.name}</span>
                    <LocalTime iso={c.createdAt} />
                  </div>
                  {c.page && <p className="mt-1 text-xs text-muted">On: {c.page}</p>}
                  <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-foreground">{c.body}</p>
                  {c.resolvedAt && (
                    <p className="mt-1.5 inline-flex items-center gap-1 text-xs text-success">
                      <CircleCheck aria-hidden="true" className="size-3.5" /> Done
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-subtle">No comments yet.</p>
          )}
        </div>

        <form onSubmit={send} className="space-y-3 border-t border-border p-4">
          <Input id="review-name" label="Your name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required autoComplete="name" />
          <Input id="review-page" label="Where on the website? (optional)" placeholder="e.g. Menu page, the top picture" value={page} onChange={(e) => setPage(e.target.value)} maxLength={200} />
          <Textarea id="review-body" label="Your comment" value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} rows={4} required />
          {/* Only robots fill this in */}
          <div aria-hidden="true" className="hidden">
            <label htmlFor="review-website">Website</label>
            <input id="review-website" tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} />
          </div>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          {sent && (
            <p role="status" className="text-sm text-success">
              Thank you! Your comment was sent.
            </p>
          )}
          <Button type="submit" loading={busy} loadingText="Sending…" fullWidth>
            Send comment
          </Button>
        </form>
      </aside>
    </div>
  );
}
