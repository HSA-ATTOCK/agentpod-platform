"use client";

import { Ellipsis, Loader2, MessageSquarePlus, MessagesSquare, PanelRight, Pencil, Share2, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";

type ChatHeaderProps = {
  title: string;
  isSample?: boolean;
  /** False for a brand-new chat (no rename/delete menu). */
  hasConversation: boolean;
  /** Rename and Delete: only for its starter, owners and admins. */
  canEdit?: boolean;
  taskPanelOpen: boolean;
  onOpenConversations: () => void;
  onToggleTaskPanel: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
  /** "Continue in a fresh chat" (set when this chat can: it has started and isn't busy). */
  onContinueFresh?: () => void;
  /** The fresh chat is being prepared. */
  continuingFresh?: boolean;
  /** "Share replay link" (set for the chat's starter, owners and admins). */
  onShare?: () => void;
};

const iconButton =
  "flex size-10 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-raised hover:text-foreground";

/** Title row above the messages, with conversation menu and Task details toggle. */
export function ChatHeader({
  title,
  isSample,
  hasConversation,
  canEdit = true,
  taskPanelOpen,
  onOpenConversations,
  onToggleTaskPanel,
  onRename,
  onDelete,
  onContinueFresh,
  continuingFresh,
  onShare,
}: ChatHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  // Close the menu on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  function finishRename(save: boolean) {
    if (save && draftTitle.trim()) onRename(draftTitle.trim());
    setRenaming(false);
  }

  return (
    <header className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-2 py-1.5 sm:px-4">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <button type="button" onClick={onOpenConversations} aria-label="Open conversations" className={`${iconButton} lg:hidden`}>
          <MessagesSquare aria-hidden="true" className="size-5" />
        </button>

        {renaming ? (
          <>
            <label htmlFor="rename-conversation" className="sr-only">
              Conversation name
            </label>
            <input
              id="rename-conversation"
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              maxLength={200}
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              onBlur={() => finishRename(true)}
              onKeyDown={(e) => {
                if (e.key === "Enter") finishRename(true);
                if (e.key === "Escape") finishRename(false);
              }}
              className="h-9 w-full min-w-0 max-w-2xl flex-1 rounded-control border border-accent bg-surface-raised px-2.5 text-sm text-foreground focus:outline-none"
            />
          </>
        ) : (
          // The whole name, over up to two lines (hover shows it all if it's longer still)
          <h1 title={title} className="line-clamp-2 min-w-0 break-words px-1 text-sm font-semibold leading-snug text-foreground sm:text-base">
            {title}
          </h1>
        )}

        {isSample && <Badge tone="info" className="hidden text-[11px] sm:inline-flex">Sample</Badge>}

        {hasConversation && (canEdit || onContinueFresh || continuingFresh || onShare) && !renaming && (
          <div ref={menuRef} className="relative">
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="Conversation options"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className={iconButton}
            >
              <Ellipsis aria-hidden="true" className="size-5" />
            </button>
            {menuOpen && (
              <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-60 max-w-[calc(100vw-2rem)] sm:left-0 sm:right-auto rounded-xl border border-border bg-surface-raised p-1 shadow-xl">
                {(onContinueFresh || continuingFresh) && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={continuingFresh}
                    onClick={() => {
                      setMenuOpen(false);
                      onContinueFresh?.();
                    }}
                    className="flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-sm text-foreground hover:bg-surface-hover disabled:opacity-60"
                  >
                    {continuingFresh ? (
                      <Loader2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 animate-spin" />
                    ) : (
                      <MessageSquarePlus aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    )}
                    <span>
                      {continuingFresh ? "Summarising…" : "Continue in a fresh chat"}
                      <span className="block text-[11px] text-subtle">Carries on from a summary: cheaper per message</span>
                    </span>
                  </button>
                )}
                {onShare && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onShare();
                    }}
                    className="flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-sm text-foreground hover:bg-surface-hover"
                  >
                    <Share2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    <span>
                      Share replay link
                      <span className="block text-[11px] text-subtle">A read-only page that replays this chat</span>
                    </span>
                  </button>
                )}
                {canEdit && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        setDraftTitle(title);
                        setRenaming(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-foreground hover:bg-surface-hover"
                    >
                      <Pencil aria-hidden="true" className="size-4" />
                      Rename
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onDelete();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-danger hover:bg-danger/10"
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                      Delete
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onToggleTaskPanel}
        aria-expanded={taskPanelOpen}
        className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-muted transition-colors hover:bg-surface-raised hover:text-foreground"
      >
        <PanelRight aria-hidden="true" className="size-4" />
        <span className="hidden sm:inline">Task details</span>
        <span className="sr-only sm:hidden">Task details</span>
      </button>
    </header>
  );
}
