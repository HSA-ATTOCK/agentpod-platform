"use client";

import { Hand, Loader2, MessageSquare, Plus, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { LocalTime } from "@/components/ui/local-time";
import { openChat } from "@/lib/chat/open-chat";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { Conversation } from "@/types/chat";

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Today" / "Yesterday" / "Previous 7 days" / "Older" (UTC days, so server and browser agree). */
function groupLabel(iso: string) {
  const dayKey = (d: Date) => d.toISOString().slice(0, 10);
  const date = new Date(iso);
  const now = new Date();
  if (dayKey(date) >= dayKey(now)) return "Today";
  if (dayKey(date) === dayKey(new Date(now.getTime() - DAY_MS))) return "Yesterday";
  if (now.getTime() - date.getTime() < 7 * DAY_MS) return "Previous 7 days";
  return "Older";
}


type ConversationListProps = {
  conversations: Conversation[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  /** Conversations with a task still running (shown with a spinner). */
  runningIds?: ReadonlySet<string>;
  /** For searching every conversation in the workspace (not only the ones loaded here). */
  workspaceId?: string;
};

type SearchHit = { id: string; title: string; updatedAt: string; snippet?: string; itemId?: string };

/** A short piece of the text around the first match. */
function snippetAround(text: string, query: string) {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return text.slice(0, 90);
  const start = Math.max(0, at - 35);
  return `${start > 0 ? "…" : ""}${text.slice(start, at + query.length + 55).replace(/\s+/g, " ")}${at + query.length + 55 < text.length ? "…" : ""}`;
}

/** Searches every conversation's title and messages in the workspace. */
async function searchAll(workspaceId: string, query: string): Promise<SearchHit[]> {
  const supabase = getSupabaseBrowser();
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const [byTitle, byText] = await Promise.all([
    supabase.from("conversations").select("id, title, updated_at").eq("workspace_id", workspaceId).ilike("title", pattern).order("updated_at", { ascending: false }).limit(30),
    supabase
      .from("conversation_items")
      .select("conversation_id, client_id, data->>text, conversations!inner(title, updated_at)")
      .eq("workspace_id", workspaceId)
      .in("type", ["user", "markdown", "text"])
      .ilike("data->>text", pattern)
      .order("created_at", { ascending: false })
      .limit(60),
  ]);
  if (byTitle.error && byText.error) throw new Error("search failed");
  const hits = new Map<string, SearchHit>();
  for (const c of byTitle.data ?? []) hits.set(c.id, { id: c.id, title: c.title, updatedAt: c.updated_at });
  for (const row of (byText.data ?? []) as unknown as { conversation_id: string; client_id: string; text: string | null; conversations: { title: string; updated_at: string } }[]) {
    const existing = hits.get(row.conversation_id);
    if (existing?.snippet) continue;
    hits.set(row.conversation_id, {
      id: row.conversation_id,
      title: existing?.title ?? row.conversations.title,
      updatedAt: existing?.updatedAt ?? row.conversations.updated_at,
      snippet: row.text ? snippetAround(row.text, query) : undefined,
      itemId: row.client_id,
    });
  }
  return [...hits.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 40);
}

/** "New chat" button, search box and grouped list of past conversations. */
export function ConversationList({ conversations, activeId, onSelect, onNewChat, runningIds, workspaceId }: ConversationListProps) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const searchId = useId();
  const trimmed = query.trim();
  // Search in every conversation and message (after a short pause in typing)
  const [results, setResults] = useState<{ query: string; hits: SearchHit[] | null; failed?: boolean } | null>(null);
  useEffect(() => {
    if (!workspaceId || trimmed.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      searchAll(workspaceId, trimmed)
        .then((hits) => !cancelled && setResults({ query: trimmed, hits }))
        .catch(() => !cancelled && setResults({ query: trimmed, hits: null, failed: true }));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [workspaceId, trimmed]);
  const searching = Boolean(workspaceId) && trimmed.length >= 2;
  const current = searching && results?.query === trimmed ? results : null;

  /** A search result: open the chat (loading it if it's older than the list) at the matching message. */
  function open(id: string, itemId?: string) {
    if (!itemId && conversations.some((c) => c.id === id)) onSelect(id);
    else openChat(router.push, id, itemId);
  }

  const filtered = conversations
    .filter((c) => c.title.toLowerCase().includes(trimmed.toLowerCase()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const groups = new Map<string, Conversation[]>();
  for (const conversation of filtered) {
    const label = groupLabel(conversation.updatedAt);
    groups.set(label, [...(groups.get(label) ?? []), conversation]);
  }

  return (
    <div className="flex h-full flex-col gap-4 p-4">
      <Button fullWidth onClick={onNewChat}>
        <Plus aria-hidden="true" className="size-4" />
        New chat
      </Button>

      <div className="relative">
        <label htmlFor={searchId} className="sr-only">
          Search conversations
        </label>
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" />
        <input
          id={searchId}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search all chats…"
          className="h-10 w-full rounded-control border border-border bg-surface-raised pl-9 pr-3 text-sm text-foreground placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
        />
      </div>

      {searching ? (
        <nav aria-label="Search results" className="relative -mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          <p aria-live="polite" className="mb-1.5 px-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">
            {!current ? "Searching all chats…" : current.failed ? "Search didn't work" : `${current.hits?.length ?? 0}${(current.hits?.length ?? 0) >= 40 ? "+" : ""} found in all chats`}
          </p>
          {current?.failed && <p className="px-2 text-sm text-danger">Couldn&apos;t search right now. Please try again.</p>}
          {current?.hits?.length === 0 && <p className="px-2 text-sm text-subtle">No chat mentions “{trimmed}”.</p>}
          <ul className="space-y-0.5">
            {current?.hits?.map((hit) => (
              <li key={hit.id}>
                <button
                  type="button"
                  onClick={() => open(hit.id, hit.itemId)}
                  aria-current={hit.id === activeId ? "page" : undefined}
                  className={cn(
                    "flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                    hit.id === activeId ? "bg-surface-hover text-foreground" : "text-muted hover:bg-surface-raised hover:text-foreground",
                  )}
                >
                  <MessageSquare aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-subtle" />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 break-words text-sm leading-snug" title={hit.title}>{hit.title}</span>
                    {hit.snippet && <span className="line-clamp-2 block text-xs text-subtle">{hit.snippet}</span>}
                    <LocalTime iso={hit.updatedAt} format="date" className="block text-[11px] text-subtle" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      ) : (
      <nav aria-label="Conversations" className="relative -mx-1 min-h-0 flex-1 space-y-5 overflow-y-auto px-1">
        {filtered.length === 0 && <p className="px-2 text-sm text-subtle">No conversations found.</p>}
        {[...groups.entries()].map(([label, items]) => (
          <div key={label}>
            <h3 className="mb-1.5 px-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">{label}</h3>
            <ul className="space-y-0.5">
              {items.map((conversation) => {
                const active = conversation.id === activeId;
                // This tab's own run, or what Baba's server says (so it shows before the chat is opened)
                const working = runningIds?.has(conversation.id) || conversation.liveStatus === "running";
                const waiting = !working && conversation.liveStatus === "needs_approval";
                return (
                  <li key={conversation.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(conversation.id)}
                      aria-current={active ? "page" : undefined}
                      title={conversation.title}
                      className={cn(
                        "flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                        active ? "bg-surface-hover text-foreground" : "text-muted hover:bg-surface-raised hover:text-foreground",
                      )}
                    >
                      {working ? (
                        <Loader2 aria-label="Working" className="mt-0.5 size-4 shrink-0 animate-spin text-accent" />
                      ) : waiting ? (
                        <Hand aria-label="Waiting for your OK" className="mt-0.5 size-4 shrink-0 text-warning" />
                      ) : (
                        <MessageSquare aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", active ? "text-accent" : "text-subtle")} />
                      )}
                      <span className="min-w-0 flex-1">
                        {/* The whole name, over two lines; anything longer shows on hover */}
                        <span className="line-clamp-2 break-words text-sm leading-snug">{conversation.title}</span>
                        <span className="flex items-center gap-1.5 text-[11px] text-subtle">
                          <LocalTime iso={conversation.updatedAt} format={groupLabel(conversation.updatedAt) === "Today" ? "time" : "date"} />
                          {working && <span className="text-accent">· Working</span>}
                          {waiting && <span className="text-warning">· Needs your OK</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      )}
    </div>
  );
}
