"use client";

import { FileText, MessageSquare, MessageSquareText, Repeat, Search, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Sheet } from "@/components/ui/sheet";
import { routes } from "@/config/routes";
import { chatHref, openChat } from "@/lib/chat/open-chat";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

type Result = {
  id: string;
  kind: "Conversation" | "Message" | "Task" | "File" | "Workflow";
  label: string;
  href: string;
  /** Results inside a chat open it (and scroll to the message) instead of following href. */
  chat?: { conversationId: string; itemId?: string; request?: string };
};

const icons: Record<Result["kind"], LucideIcon> = {
  Conversation: MessageSquare,
  Message: MessageSquareText,
  Task: MessageSquare,
  File: FileText,
  Workflow: Repeat,
};

/** Escape characters that have a meaning in a Postgres ILIKE pattern. */
function likePattern(text: string) {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** A short piece of the message around the first match. */
function snippet(full: string, query: string) {
  const clean = full.replace(/\s+/g, " ");
  const at = clean.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, at - 40);
  return `${start > 0 ? "…" : ""}${clean.slice(start, start + 110)}${clean.length > start + 110 ? "…" : ""}`;
}

async function search(workspaceId: string, text: string): Promise<Result[]> {
  const supabase = getSupabaseBrowser();
  const pattern = likePattern(text);
  const [conversations, tasks, files, workflows, messages] = await Promise.all([
    supabase.from("conversations").select("id, title").eq("workspace_id", workspaceId).ilike("title", pattern).order("updated_at", { ascending: false }).limit(5),
    supabase.from("tasks").select("id, request, conversation_id").eq("workspace_id", workspaceId).ilike("request", pattern).order("started_at", { ascending: false }).limit(5),
    supabase.from("files").select("id, name, conversation_id").eq("workspace_id", workspaceId).ilike("name", pattern).order("created_at", { ascending: false }).limit(5),
    supabase.from("workflows").select("id, name").eq("workspace_id", workspaceId).ilike("name", pattern).limit(5),
    // Words inside chat messages (yours and Baba's replies)
    supabase
      .from("conversation_items")
      .select("id, client_id, conversation_id, data")
      .eq("workspace_id", workspaceId)
      .in("type", ["user", "markdown", "text"])
      .ilike("data->>text", pattern)
      .order("created_at", { ascending: false })
      .limit(6),
  ]);
  const seenConversations = new Set((conversations.data ?? []).map((c) => c.id));
  return [
    ...(conversations.data ?? []).map((c) => ({
      id: `c-${c.id}`,
      kind: "Conversation" as const,
      label: c.title,
      href: chatHref(c.id),
      chat: { conversationId: c.id },
    })),
    ...(tasks.data ?? [])
      .filter((t) => !t.conversation_id || !seenConversations.has(t.conversation_id))
      .map((t) => ({
        id: `t-${t.id}`,
        kind: "Task" as const,
        label: t.request,
        href: t.conversation_id ? chatHref(t.conversation_id) : routes.activity,
        chat: t.conversation_id ? { conversationId: t.conversation_id, request: t.request } : undefined,
      })),
    ...(messages.data ?? [])
      .filter((m) => !seenConversations.has(m.conversation_id))
      .map((m) => ({
        id: `m-${m.id}`,
        kind: "Message" as const,
        label: snippet(String((m.data as { text?: string } | null)?.text ?? ""), text),
        href: chatHref(m.conversation_id, m.client_id),
        chat: { conversationId: m.conversation_id, itemId: m.client_id },
      })),
    ...(files.data ?? []).map((f) => ({ id: `f-${f.id}`, kind: "File" as const, label: f.name, href: routes.projects })),
    ...(workflows.data ?? []).map((w) => ({ id: `w-${w.id}`, kind: "Workflow" as const, label: w.name, href: routes.workflows })),
  ];
}

/**
 * Searches conversations, tasks, files and workflows in this workspace. ⌘K / Ctrl+K focuses it.
 * "bar": the box in the top bar (large screens). "screen": full-screen search on phones (see MobileSearch).
 */
export function GlobalSearch({ workspaceId, variant = "bar", onDone }: { workspaceId: string; variant?: "bar" | "screen"; onDone?: () => void }) {
  const screen = variant === "screen";
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const inputId = screen ? "app-search-phone" : "app-search";
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[] | null>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);

  // ⌘K / Ctrl+K
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        inputRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Search as you type (debounced)
  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      search(workspaceId, text)
        .then((found) => {
          if (cancelled) return;
          setResults(found);
          setHighlight(0);
        })
        .catch(() => !cancelled && setResults([]));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, workspaceId]);

  const shown = query.trim().length >= 2 ? results : null;

  async function go(result: Result) {
    onDone?.();
    setOpen(false);
    setQuery("");
    setResults(null);
    inputRef.current?.blur();
    if (!result.chat) return router.push(result.href);
    let { itemId } = result.chat;
    const { conversationId, request } = result.chat;
    // A task: go to the message that asked for it
    if (!itemId && request) {
      const { data } = await getSupabaseBrowser()
        .from("conversation_items")
        .select("client_id")
        .eq("conversation_id", conversationId)
        .eq("type", "user")
        .eq("data->>text", request)
        .order("position", { ascending: false })
        .limit(1);
      itemId = data?.[0]?.client_id;
    }
    openChat(router.push, conversationId, itemId);
  }

  return (
    <div role="search" className={cn("w-full", !screen && "relative max-w-96")}>
      <label htmlFor={inputId} className="sr-only">
        Search conversations, tasks, files and workflows
      </label>
      <div className="relative">
      <Search aria-hidden="true" className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
      <input
        ref={inputRef}
        id={inputId}
        type="search"
        autoFocus={screen}
        enterKeyHint="search"
        autoComplete="off"
        role="combobox"
        aria-expanded={open && shown !== null}
        aria-controls={listId}
        aria-activedescendant={shown?.[highlight] ? `${listId}-${highlight}` : undefined}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => !screen && setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!shown?.length) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setHighlight((h) => (h + 1) % shown.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHighlight((h) => (h - 1 + shown.length) % shown.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            void go(shown[highlight]);
          } else if (e.key === "Escape") {
            setOpen(false);
            if (screen) onDone?.();
          }
        }}
        placeholder="Search chats, tasks, files…"
        className="h-11 w-full rounded-control border border-border bg-surface pl-9 pr-3 text-sm lg:h-10 lg:pr-14 text-foreground placeholder:text-subtle transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
      />
      <kbd className="absolute right-2.5 max-lg:hidden top-1/2 -translate-y-1/2 rounded border border-border bg-surface-raised px-1.5 py-0.5 font-mono text-[10px] text-subtle">
        ⌘K
      </kbd>
      </div>

      {(open || screen) && shown !== null && (
        <ul
          id={listId}
          role="listbox"
          className={cn(
            "overflow-y-auto rounded-card border border-border bg-surface p-1.5",
            screen ? "mt-3" : "absolute left-0 right-0 top-12 z-50 max-h-96 shadow-2xl",
          )}
        >
          {shown.length === 0 ? (
            <li className="px-3 py-6 text-center text-sm text-subtle">No results for &ldquo;{query.trim()}&rdquo;</li>
          ) : (
            shown.map((result, i) => {
              const Icon = icons[result.kind];
              return (
                <li
                  key={result.id}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === highlight}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    void go(result);
                  }}
                  onMouseEnter={() => setHighlight(i)}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-3 py-2.5 text-sm",
                    i === highlight ? "bg-surface-raised text-foreground" : "text-muted",
                  )}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0 text-accent" />
                  <span className="min-w-0 flex-1 truncate">{result.label}</span>
                  <span className="shrink-0 text-[11px] text-subtle">{result.kind}</span>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}

/** Phones and tablets: a search button in the top bar that opens search full screen. */
export function MobileSearch({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Search"
        className="flex size-11 items-center justify-center rounded-control text-muted transition-colors hover:text-foreground"
      >
        <Search aria-hidden="true" className="size-5" />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} side="full" title="Search">
        <div className="p-4">
          <GlobalSearch workspaceId={workspaceId} variant="screen" onDone={() => setOpen(false)} />
        </div>
      </Sheet>
    </>
  );
}
