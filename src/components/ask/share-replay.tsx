"use client";

import { Check, Copy, ExternalLink, Link2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";

type Share = { url: string; createdAt: string; views: number };

/**
 * "Share replay link": makes (or stops) a public, read-only page that replays this chat step by
 * step, for showing a client or for marketing. Files and private details are never on it.
 */
export function ShareReplayDialog({ conversationId, open, onClose }: { conversationId: string; open: boolean; onClose: () => void }) {
  const [share, setShare] = useState<Share | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    fetch(`/api/baba/share?conversation=${encodeURIComponent(conversationId)}`)
      .then((r) => r.json())
      .then((body: { share?: Share | null; error?: string; notice?: string }) => {
        if (!live) return;
        setShare(body.share ?? null);
        setError(body.error ?? body.notice ?? null);
      })
      .catch(() => live && setError("Couldn't check this chat's link. Try again."))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [open, conversationId]);

  async function change(method: "POST" | "DELETE") {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(method === "POST" ? "/api/baba/share" : `/api/baba/share?conversation=${encodeURIComponent(conversationId)}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "POST" ? JSON.stringify({ conversation: conversationId }) : undefined,
      });
      const body = (await response.json().catch(() => ({}))) as { share?: Share | null; error?: string };
      if (!response.ok) throw new Error(body.error ?? "That didn't work. Try again.");
      setShare(body.share ?? null);
      setCopied(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!share) return;
    try {
      await navigator.clipboard.writeText(share.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Couldn't copy. Select the link and copy it yourself.");
    }
  }

  return (
    <Sheet open={open} onClose={onClose} side="center" title="Share replay link">
      <div className="space-y-4 p-4">
        <p className="text-sm text-muted">
          A read-only page that replays this chat step by step: what was asked, the steps Baba took and its replies. Anyone with the link can watch it, without signing in.
        </p>
        <p className="text-xs text-subtle">Not included: files, connection and key boxes, approval details and error messages. Search engines don&apos;t list it.</p>
        {error && <Alert variant="error">{error}</Alert>}
        {loading ? (
          <div className="flex justify-center py-4">
            <Spinner />
          </div>
        ) : share ? (
          <div className="space-y-3">
            <div className="flex gap-2">
              <label htmlFor="replay-link" className="sr-only">
                Replay link
              </label>
              <input
                id="replay-link"
                readOnly
                value={share.url}
                onFocus={(e) => e.currentTarget.select()}
                className="h-10 min-w-0 flex-1 rounded-control border border-border bg-surface-raised px-3 font-mono text-xs text-foreground"
              />
              <Button onClick={() => void copy()} className="shrink-0">
                {copied ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <a href={share.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline">
                Open the replay <ExternalLink aria-hidden="true" className="size-3.5" />
              </a>
              <span className="text-xs text-subtle">
                {share.views === 1 ? "Watched once" : `Watched ${share.views} times`}
              </span>
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void change("POST")}>
                New link
              </Button>
              <Button variant="danger" size="sm" disabled={busy} onClick={() => void change("DELETE")}>
                Stop sharing
              </Button>
            </div>
            <p className="text-xs text-subtle">New link: the old one stops working. Stop sharing: the page goes away for everyone.</p>
          </div>
        ) : (
          <Button onClick={() => void change("POST")} loading={busy} fullWidth>
            <Link2 aria-hidden="true" className="size-4" /> Make the link
          </Button>
        )}
      </div>
    </Sheet>
  );
}
