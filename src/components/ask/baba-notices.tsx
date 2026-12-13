"use client";

import { CalendarCheck, CircleAlert, Inbox, Workflow, MessagesSquare, ShieldCheck, Sparkles, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button, buttonClasses } from "@/components/ui/button";
import { DISMISSED_KEY, dismiss, noticeView, parseDismissed, visibleNotices, type Dismissed, type Notice, type NoticeKind } from "@/lib/notices";

const ICONS: Record<NoticeKind, typeof Inbox> = {
  heyreach_replies: MessagesSquare,
  deploy_failed: TriangleAlert,
  form_messages: Inbox,
  approvals: ShieldCheck,
  task_failed: CircleAlert,
  n8n_failed: Workflow,
  weekly_summary: CalendarCheck,
};

const TONE: Record<NoticeKind, string> = {
  heyreach_replies: "bg-info/15 text-info",
  deploy_failed: "bg-danger/15 text-danger",
  form_messages: "bg-accent/15 text-accent",
  approvals: "bg-warning/15 text-warning",
  task_failed: "bg-danger/15 text-danger",
  n8n_failed: "bg-danger/15 text-danger",
  weekly_summary: "bg-success/15 text-success",
};

const SHOWN = 3;

function readDismissed(): Dismissed {
  try {
    return parseDismissed(localStorage.getItem(DISMISSED_KEY));
  } catch {
    return {};
  }
}

/**
 * "Baba noticed": things worth acting on (new replies, a failed deploy, form messages...), each
 * with a one-tap action. Dismissed ones stay away until something new happens. Only for people
 * who can give Baba tasks.
 */
export function BabaNotices({ onSend }: { onSend: (prompt: string) => void }) {
  const [notices, setNotices] = useState<Notice[]>([]);
  const [dismissed, setDismissed] = useState<Dismissed>({});
  const [all, setAll] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    function load() {
      fetch("/api/baba/notices", { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : { notices: [] }))
        .then((body: { notices?: Notice[] }) => {
          setDismissed(readDismissed());
          setNotices(Array.isArray(body.notices) ? body.notices : []);
        })
        .catch(() => {});
    }
    load();
    // Coming back to the tab: check again (a deploy may have failed meanwhile)
    const onVisible = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  function hide(notice: Notice) {
    const next = dismiss(dismissed, notice);
    setDismissed(next);
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    } catch {
      // Private mode: it's hidden until the page reloads
    }
  }

  const visible = visibleNotices(notices, dismissed);
  if (!visible.length) return null;
  const shown = all ? visible : visible.slice(0, SHOWN);

  return (
    <section aria-labelledby="notices-title" className="mb-6 w-full max-w-2xl">
      <h2 id="notices-title" className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-subtle">
        <Sparkles aria-hidden="true" className="size-3.5 text-accent" /> Baba noticed
      </h2>
      <ul className="space-y-2">
        {shown.map(({ notice, count }) => {
          const view = noticeView(notice, count);
          const Icon = ICONS[notice.kind];
          const act = () => {
            hide(notice);
            if (view.action.prompt) onSend(view.action.prompt);
          };
          return (
            <li key={notice.id} className="flex items-center gap-3 rounded-card border border-border bg-surface p-3 shadow-sm">
              <span className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${TONE[notice.kind]}`}>
                <Icon aria-hidden="true" className="size-4" />
              </span>
              <p className="min-w-0 flex-1 text-sm text-foreground">{view.title}</p>
              {view.action.prompt ? (
                <Button size="sm" onClick={act} className="shrink-0">
                  {view.action.label}
                </Button>
              ) : view.action.href ? (
                <Link href={view.action.href} onClick={() => hide(notice)} className={buttonClasses({ size: "sm", className: "shrink-0" })}>
                  {view.action.label}
                </Link>
              ) : null}
              <button
                type="button"
                onClick={() => hide(notice)}
                aria-label={`Dismiss: ${view.title}`}
                title="Dismiss"
                className="-mr-1 flex size-9 shrink-0 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-surface-raised hover:text-foreground"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </li>
          );
        })}
      </ul>
      {visible.length > SHOWN && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 text-xs font-medium text-accent hover:underline">
          {all ? "Show fewer" : `Show ${visible.length - SHOWN} more`}
        </button>
      )}
    </section>
  );
}
