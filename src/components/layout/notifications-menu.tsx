"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

type Note = {
  id: string;
  title: string;
  text: string;
  at: string;
  href: string;
  tone: "success" | "danger" | "warning";
  /** A message in the inbox (notifications table): read state is saved on the account. Tasks use the last-seen time in this browser. */
  inbox: boolean;
  readAt: string | null;
};

const SEEN_KEY = "baba:notifications-seen";

function readSeen() {
  try {
    return localStorage.getItem(SEEN_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Bell menu: finished, failed and paused tasks from the last 7 days. */
export function NotificationsMenu({ workspaceId, className }: { workspaceId: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [seen, setSeen] = useState("");
  // Bumped to load the list again: when the menu opens and every minute while the tab is visible
  const [refresh, setRefresh] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const supabase = getSupabaseBrowser();
    Promise.all([
      supabase
        .from("tasks")
        .select("id, request, status, started_at, finished_at, conversation_id")
        .eq("workspace_id", workspaceId)
        .in("status", ["succeeded", "failed", "paused", "needs_approval"])
        .gte("started_at", since)
        .order("started_at", { ascending: false })
        .limit(8),
      // Personal notifications (account, registrations for admins, platform messages)
      supabase.from("notifications").select("id, kind, title, body, link, created_at, read_at").gte("created_at", since).order("created_at", { ascending: false }).limit(8),
    ]).then(([{ data }, { data: inbox }]) => {
      if (cancelled) return;
      setSeen(readSeen());
      const taskNotes: Note[] = (data ?? []).map((t) => ({
        id: t.id,
        title:
          t.status === "succeeded"
            ? "Task finished"
            : t.status === "failed"
              ? "Task failed"
              : t.status === "needs_approval"
                ? "Needs your approval"
                : "Paused at spending cap",
        text: t.request,
        at: t.finished_at ?? t.started_at,
        href: t.conversation_id ? `${routes.ask}?c=${t.conversation_id}` : routes.activity,
        tone: t.status === "succeeded" ? "success" : t.status === "failed" ? "danger" : "warning",
        inbox: false,
        readAt: null,
      }));
      const inboxNotes: Note[] = (inbox ?? []).map((n) => ({
        id: n.id,
        title: n.title,
        text: n.body,
        at: n.created_at,
        href: n.link ?? routes.dashboard,
        tone: n.kind === "success" ? "success" : n.kind === "danger" ? "danger" : "warning",
        inbox: true,
        readAt: n.read_at,
      }));
      setNotes([...inboxNotes, ...taskNotes].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10));
    });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, refresh]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") setRefresh((n) => n + 1);
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    function onClick(event: MouseEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const isRead = (n: Note) => (n.inbox ? n.readAt !== null : n.at <= seen);
  const unread = (notes ?? []).filter((n) => !isRead(n)).length;

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) setRefresh((n) => n + 1);
  }

  /** Marks these as read: inbox messages on the account (every device), tasks in this browser. */
  async function markRead(list: Note[]) {
    const now = new Date().toISOString();
    const inboxIds = list.filter((n) => n.inbox && !n.readAt).map((n) => n.id);
    const latestTask = list.filter((n) => !n.inbox).reduce((max, n) => (n.at > max ? n.at : max), seen);
    setNotes((current) => current?.map((n) => (inboxIds.includes(n.id) ? { ...n, readAt: now } : n)) ?? current);
    if (latestTask > seen) {
      try {
        localStorage.setItem(SEEN_KEY, latestTask);
      } catch {
        // private mode: the dot just won't remember
      }
      setSeen(latestTask);
    }
    if (inboxIds.length) await getSupabaseBrowser().from("notifications").update({ read_at: now }).in("id", inboxIds);
  }

  return (
    <div ref={ref} className={cn("relative", className)}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={unread ? `Notifications (${unread} unread)` : "Notifications"}
        className="relative flex size-10 items-center justify-center rounded-control border border-border bg-surface text-muted transition-colors hover:bg-surface-raised hover:text-foreground"
      >
        <Bell aria-hidden="true" className="size-4" />
        {unread > 0 && (
          <span aria-hidden="true" className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-foreground">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-12 z-50 w-80 max-w-[calc(100vw-1.5rem)] max-sm:fixed max-sm:inset-x-3 max-sm:top-[3.75rem] max-sm:w-auto max-sm:max-w-none flex max-h-[calc(100dvh-9rem-env(safe-area-inset-bottom))] flex-col rounded-card border border-border bg-surface p-1.5 shadow-2xl">
          <div className="flex items-center justify-between gap-2 px-3 py-1">
            <p className="text-xs font-semibold text-foreground">Notifications{unread > 0 ? ` · ${unread} unread` : ""}</p>
            {unread > 0 && (
              <button type="button" onClick={() => void markRead(notes ?? [])} className="min-h-9 text-xs font-medium text-accent hover:underline">
                Mark all as read
              </button>
            )}
          </div>
          {!notes ? (
            <p className="px-3 py-6 text-center text-sm text-subtle">Loading…</p>
          ) : notes.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-subtle">Nothing new in the last 7 days.</p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {notes.map((note) => (
                <li key={note.id}>
                  <Link
                    href={note.href}
                    onClick={() => {
                      void markRead([note]);
                      setOpen(false);
                    }}
                    className={cn("flex gap-3 rounded-control px-3 py-2.5 hover:bg-surface-raised", isRead(note) && "opacity-70")}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mt-1.5 size-2 shrink-0 rounded-full",
                        note.tone === "success" ? "bg-success" : note.tone === "danger" ? "bg-danger" : "bg-warning",
                      )}
                    />
                    <span className="min-w-0">
                      <span className={cn("block text-xs text-foreground", isRead(note) ? "font-normal" : "font-semibold")}>
                        {note.title}
                        {!isRead(note) && <span className="sr-only"> (unread)</span>}
                      </span>
                      <span className="block truncate text-xs text-muted">{note.text}</span>
                      <LocalTime iso={note.at} format="relative" className="block text-[11px] text-subtle" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link href={routes.activity} onClick={() => setOpen(false)} className="block shrink-0 border-t border-border px-3 py-2.5 text-center text-xs font-medium text-accent hover:underline">
            View all activity
          </Link>
        </div>
      )}
    </div>
  );
}
