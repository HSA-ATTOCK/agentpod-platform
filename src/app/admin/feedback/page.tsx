import { ThumbsDown, ThumbsUp } from "lucide-react";
import type { Metadata } from "next";
import { AdminPage } from "@/components/admin/admin-page";
import { FeedbackActions } from "@/components/admin/feedback-actions";
import { LinkTabs } from "@/components/admin/link-tabs";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import { listFeedback, type FeedbackFilter } from "@/lib/feedback/feedback";
import { requirePlatformAdmin } from "@/lib/platform/admin";

export const metadata: Metadata = { title: "Feedback" };

const FILTERS: FeedbackFilter[] = ["dislikes", "likes", "resolved", "all"];

const EMPTY: Record<FeedbackFilter, string> = {
  dislikes: "No dislikes waiting",
  likes: "No new likes",
  resolved: "Nothing marked fixed yet",
  all: "No feedback yet",
};

async function Content({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const [ctx, params] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const filter: FeedbackFilter = FILTERS.includes(params.show as FeedbackFilter) ? (params.show as FeedbackFilter) : "dislikes";
  const { rows, counts, missing } = await listFeedback(ctx, filter);
  const labels: Record<FeedbackFilter, string> = {
    dislikes: `Dislikes to look at${counts.dislikes ? ` (${counts.dislikes})` : ""}`,
    likes: `New likes${counts.likes ? ` (${counts.likes})` : ""}`,
    resolved: "Fixed / seen",
    all: "All",
  };

  return (
    <div className="space-y-4">
      <LinkTabs label="Show" value={filter} options={FILTERS.map((f) => ({ value: f, label: labels[f], href: `${routes.admin}/feedback?show=${f}` }))} />
      {missing ? (
        <Alert variant="warning">
          The Feedback page needs its database table: run supabase/migrations/20261226090000_message_feedback.sql in the Supabase SQL editor.
          Until then the thumbs in Ask Baba can&apos;t be saved.
        </Alert>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={filter === "likes" ? ThumbsUp : ThumbsDown}
          title={EMPTY[filter]}
          description="When someone taps 👍 or 👎 under one of Baba's messages, it shows up here with their note, what they asked and what Baba replied."
        />
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => {
            const disliked = row.rating === "down";
            const person = row.personName || row.personEmail || "this person";
            return (
              <li key={row.id} className="rounded-card border border-border bg-surface p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  {/* At least 16rem wide, so on phones the buttons move below instead of squeezing it */}
                  <div className="min-w-0 flex-1 basis-64 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={disliked ? "danger" : "success"}>
                        {disliked ? <ThumbsDown aria-hidden="true" className="mr-1 size-3" /> : <ThumbsUp aria-hidden="true" className="mr-1 size-3" />}
                        {disliked ? "Disliked" : "Liked"}
                      </Badge>
                      {row.status === "resolved" && <Badge tone="neutral">{disliked ? "Fixed" : "Seen"}</Badge>}
                      {row.notified_at && <Badge tone="info">Person told</Badge>}
                      <span className="text-xs text-muted">
                        <LocalTime iso={row.updated_at} format="relative" />
                      </span>
                    </div>
                    <p className="text-xs text-muted">
                      <span className="font-medium text-foreground">{person}</span>
                      {row.personEmail && row.personName && <span> · {row.personEmail}</span>}
                      {row.workspaceName && <span> · {row.workspaceName}</span>}
                      {row.chatTitle && <span className="wrap-anywhere"> · chat “{row.chatTitle}”</span>}
                    </p>
                    {row.note ? (
                      <blockquote className={`wrap-anywhere whitespace-pre-wrap border-l-2 pl-3 text-sm text-foreground ${disliked ? "border-danger" : "border-success"}`}>
                        {row.note}
                      </blockquote>
                    ) : (
                      <p className="text-sm italic text-subtle">No note written.</p>
                    )}
                    {row.status === "resolved" && row.admin_note && (
                      <p className="wrap-anywhere whitespace-pre-wrap text-xs text-muted">
                        <span className="font-semibold text-foreground">What was done: </span>
                        {row.admin_note}
                      </p>
                    )}
                  </div>
                  <FeedbackActions id={row.id} resolved={row.status === "resolved"} disliked={disliked} person={person} adminNote={row.admin_note} />
                </div>
                <details className="mt-3">
                  <summary className="cursor-pointer text-xs font-medium text-accent">What they asked and what Baba replied</summary>
                  <div className="mt-2 space-y-3 text-sm">
                    <div>
                      <p className="text-xs font-semibold text-muted">They asked</p>
                      <p className="wrap-anywhere whitespace-pre-wrap text-foreground">{row.request || "—"}</p>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-muted">Baba&apos;s message they rated</p>
                      <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap rounded-control border border-border bg-background p-3 font-sans text-[13px] leading-relaxed text-foreground">
                        {row.message || "—"}
                      </pre>
                    </div>
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function FeedbackPage(props: { searchParams: Promise<{ show?: string }> }) {
  return (
    <AdminPage
      title="Feedback"
      description="Likes and dislikes on Baba's messages, with the person's note. Mark a dislike fixed once you've dealt with it, and tell them if you like. If they change their rating or note, it comes back here."
    >
      <Content searchParams={props.searchParams} />
    </AdminPage>
  );
}
