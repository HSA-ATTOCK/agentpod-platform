"use client";

import { MessageSquareReply, Star } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { fieldLabelClasses, selectClasses, textareaClasses } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";

type Review = { id: string; stars: number; author: string; text: string; created: string; reply: string | null };
type Profile = { location: string; title: string; average: number | null; total: number; waiting: number; reviews: Review[] };
type State = { connected: boolean; profiles: Profile[]; canManage: boolean };

const TONES = [
  { value: "friendly", label: "Friendly" },
  { value: "formal", label: "Formal" },
  { value: "short", label: "Short" },
];

function Stars({ n }: { n: number }) {
  return (
    <span className="inline-flex items-center gap-0.5 text-warning" aria-label={`${n} out of 5 stars`} role="img">
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} aria-hidden="true" className={`size-3.5 ${i <= n ? "fill-current" : "opacity-30"}`} />
      ))}
    </span>
  );
}

/** One review: its text, the reply on Google, and (owners and admins) Draft a reply → edit → Post reply. */
function ReviewItem({ profile, review, canManage, onPosted }: { profile: Profile; review: Review; canManage: boolean; onPosted: (reply: string) => void }) {
  const [open, setOpen] = useState(false);
  const [tone, setTone] = useState("friendly");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"draft" | "post" | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const ids = useId();
  const placeholders = /\[[^\]\n]{1,80}\]/.test(text);

  async function call(kind: "draft" | "post") {
    setBusy(kind);
    setError("");
    setDone("");
    try {
      const body = kind === "draft" ? { location: profile.location, reviewId: review.id, tone } : { location: profile.location, reviewId: review.id, comment: text };
      const response = await fetch(`/api/reviews/${kind === "draft" ? "draft" : "reply"}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "That didn't work.");
      if (kind === "draft") {
        setText(data.reply);
        setDone(`Draft ready${data.costCents ? ` (about $${(data.costCents / 100).toFixed(2)})` : ""}. Check it and fill in anything in [brackets] before posting.`);
      } else {
        onPosted(text.trim());
        setOpen(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <Stars n={review.stars} />
        <span className="font-medium">{review.author}</span>
        {review.created && (
          <span className="text-xs text-muted">
            <LocalTime iso={review.created} />
          </span>
        )}
        {review.reply === null && <span className="rounded bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning">No reply yet</span>}
      </div>
      <p className="text-sm whitespace-pre-line">{review.text || <span className="text-muted">(stars only, no words)</span>}</p>
      {review.reply !== null && (
        <div className="rounded-control border-l-2 border-border bg-surface-raised px-3 py-2 text-sm">
          <p className="text-xs font-semibold text-muted">Your reply</p>
          <p className="whitespace-pre-line">{review.reply}</p>
        </div>
      )}
      {canManage && !open && (
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
          <MessageSquareReply aria-hidden="true" className="size-3.5" /> {review.reply === null ? "Draft a reply" : "Change the reply"}
        </Button>
      )}
      {canManage && open && (
        <div className="space-y-2 rounded-control border border-border p-3">
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor={`${ids}-tone`} className={fieldLabelClasses}>
                Tone
              </label>
              <select id={`${ids}-tone`} className={`${selectClasses} mt-1`} value={tone} onChange={(e) => setTone(e.target.value)}>
                {TONES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <Button size="sm" variant="secondary" loading={busy === "draft"} disabled={busy !== null} onClick={() => call("draft")}>
              {text ? "Draft again" : "Draft with Baba"}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
          <div>
            <label htmlFor={`${ids}-text`} className={fieldLabelClasses}>
              Reply (everyone on Google sees it)
            </label>
            <textarea id={`${ids}-text`} className={`${textareaClasses} mt-1`} rows={6} value={text} maxLength={4096} onChange={(e) => setText(e.target.value)} placeholder="Write a reply, or press Draft with Baba." />
          </div>
          {placeholders && <p className="text-xs text-warning">Fill in or remove the parts in [square brackets] before posting.</p>}
          <Button size="sm" loading={busy === "post"} disabled={busy !== null || !text.trim() || placeholders} onClick={() => call("post")}>
            Post reply on Google
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="text-sm text-success">
          {done}
        </p>
      )}
    </li>
  );
}

/** The Reviews page: every Business Profile with its reviews, those waiting for a reply first. */
export function ReviewsView() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [posted, setPosted] = useState("");

  useEffect(() => {
    let gone = false;
    fetch("/api/reviews")
      .then(async (response) => ({ ok: response.ok, data: await response.json().catch(() => ({})) }))
      .then(({ ok, data }) => {
        if (gone) return;
        if (ok) setState(data as State);
        else setError(data.error ?? "Couldn't load your reviews.");
      })
      .catch(() => !gone && setError("Couldn't load your reviews."));
    return () => {
      gone = true;
    };
  }, []);

  function markPosted(location: string, id: string, reply: string) {
    setState((s) =>
      s && {
        ...s,
        profiles: s.profiles.map((p) => {
          if (p.location !== location) return p;
          const reviews = p.reviews.map((r) => (r.id === id ? { ...r, reply } : r));
          return { ...p, reviews, waiting: reviews.filter((r) => r.reply === null).length };
        }),
      },
    );
    setPosted("Reply posted on Google. It can take a few minutes to show there.");
  }

  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {error}
      </p>
    );
  if (!state) return <p className="text-sm text-muted">Loading your reviews from Google…</p>;
  if (!state.connected)
    return (
      <Card>
        <EmptyState
          icon={Star}
          title="Connect your Google Business Profile"
          description="Connect Google in Integrations and allow Business Profile access. Then your reviews show here and Baba can draft replies."
          action={<ButtonLink href={routes.integrations}>Open Integrations</ButtonLink>}
        />
      </Card>
    );
  if (!state.profiles.length)
    return (
      <Card>
        <EmptyState icon={Star} title="No Business Profiles found" description="This Google account doesn't manage a Business Profile. Add it as a manager in Business Profile settings, or connect the account that owns it." />
      </Card>
    );

  return (
    <div className="space-y-6">
      {posted && (
        <p role="status" className="text-sm text-success">
          {posted}
        </p>
      )}
      {!state.canManage && <p className="text-sm text-muted">Owners and admins can reply to reviews.</p>}
      {state.profiles.map((p) => (
        <Card key={p.location} className="overflow-hidden p-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <h2 className="text-base font-semibold">{p.title}</h2>
            <p className="text-sm text-muted">
              {p.average !== null ? `${p.average.toFixed(1)}★ from ${p.total} review${p.total === 1 ? "" : "s"}` : `${p.total} review${p.total === 1 ? "" : "s"}`}
              {p.waiting ? ` · ${p.waiting} waiting for a reply` : " · all answered"}
            </p>
          </div>
          {p.reviews.length ? (
            <ul className="divide-y divide-border">
              {p.reviews.map((r) => (
                <ReviewItem key={r.id} profile={p} review={r} canManage={state.canManage} onPosted={(reply) => markPosted(p.location, r.id, reply)} />
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3 text-sm text-muted">No reviews yet.</p>
          )}
        </Card>
      ))}
    </div>
  );
}
