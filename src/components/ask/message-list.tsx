"use client";

import { workflowLinkFromChat } from "@/lib/workflows/from-chat";
import { routes } from "@/config/routes";
import { ArrowDown } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isConnectionNoise } from "@/lib/baba/client";
import { itemToPlainText } from "@/lib/chat-meta";
import { cn } from "@/lib/utils";
import type { ChatItem } from "@/types/chat";
import { ApprovalCard } from "./approval-card";
import { BabaRow } from "./baba-avatar";
import { BudgetPausedCard } from "./budget-paused-card";
import { Clamped } from "./clamped";
import {
  AnswerView,
  ErrorMessage,
  FileCard,
  ProgressBlock,
  SourcesRow,
  TextReply,
  UserMessage,
} from "./chat-items";
import { CopyProgressCard } from "./copy-progress-card";
import { DeployProgressCard } from "./deploy-progress-card";
import { HandoverCard } from "./handover-card";
import { ConnectRequestCard, GoogleAppCard, KeyRequestCard, DatabaseRequestCard, OAuthAppCard } from "./connect-cards";
import { ChoicesCard } from "./choices-card";
import { CloudflareRequestCard } from "./cloudflare-card";
import { HeyReachRequestCard } from "./heyreach-card";
import { N8nRequestCard } from "./n8n-card";
import { HostingerRequestCard } from "./hostinger-card";
import { GitHubRequestCard } from "./github-card";
import { WhatsAppRequestCard } from "./whatsapp-card";
import { VercelRequestCard } from "./vercel-card";
import { MarkdownReply } from "./markdown-reply";
import { MessageActions, type FeedbackValue } from "./message-actions";
import { MessageComments, useChatComments } from "./message-comments";
import { TaskTime } from "./task-time";
import { ToolApprovalCard } from "./tool-approval-card";
import { WorkingStatus } from "./working-status";
import { TeamBoard } from "./team-board";
import { teamOnTask, type TeamLive } from "@/lib/chat/team";

type MessageListProps = {
  items: ChatItem[];
  /** The chat's workspace (for saving a request as a template). */
  workspaceId?: string;
  working: boolean;
  onUpdateItem: (itemId: string, patch: Partial<ChatItem>) => void;
  /** `trust`: approve and let Baba do this kind of step without asking for a while (owners and admins). */
  onToolDecision: (itemId: string, toolUseId: string, allow: boolean, trust?: "hour" | "day" | "always") => Promise<void>;
  /** `addCents`: the amount picked on the "paused at cap" card (one of `continueChoices`). */
  onContinue: (itemId: string, addCents?: number) => void;
  /** The amounts Continue may add, in cents, smallest first (the card offers each). */
  continueChoices?: number[];
  /** Spend so far, shown on the "paused at cap" card. */
  cost?: { cents: number; capCents: number | null };
  onRetry: () => void;
  /** Continue a task that stopped on an error, from where it stopped. */
  onCarryOn?: () => void;
  /** For the Connect / API-key cards Baba can put in the chat. */
  canManage: boolean;
  conversationId: string;
  onSend: (text: string) => void;
  /** Puts the last message back in the box to change and send again. */
  onEdit?: (text: string) => void;
  /** When the running task started (shows a live timer under it). */
  runStartedAt?: number;
  /** False for viewers: they see the chat but can't approve, retry, continue or connect. */
  canWrite?: boolean;
  /** Scroll to this message and highlight it (a search result); focusKey changes to do it again. */
  focusItemId?: string;
  focusKey?: number;
  /** What each specialist on the task is doing now (the team board). */
  teamLive?: TeamLive;
};

type Handlers = Pick<
  MessageListProps,
  "onUpdateItem" | "onToolDecision" | "onContinue" | "continueChoices" | "cost" | "working" | "canManage" | "conversationId" | "onSend"
> & {
  /** Set on the error a task stopped on (the latest one), when it can be carried on. */
  carryOn?: () => void;
  /** An update Baba wrote while working (not the turn's last reply): long ones fold up. */
  interim?: boolean;
  /** False for viewers: they can look at versions but not pick one. */
  canWrite?: boolean;
};

// Item types that get Copy / Retry / Helpful buttons underneath
const WITH_ACTIONS = new Set<ChatItem["type"]>(["progress", "answer", "text", "markdown"]);
// Item types that ask the person to act (approve, connect, continue...): shown read-only to viewers
const NEEDS_ACTION = new Set<ChatItem["type"]>(["tool_approval", "approval", "budget_paused", "connect_request", "key_request", "google_app_request", "db_request", "vercel_request", "hostinger_request", "github_request", "cloudflare_request", "heyreach_request", "n8n_request", "oauth_app_request", "whatsapp_request"]);
/** What the person had asked before the message at `index` (their last message before it). */
function askedBefore(items: ChatItem[], index: number) {
  for (let i = index - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type === "user") return item.text;
  }
  return "";
}

// Item types that sit under the previous Baba message without their own avatar
const NO_AVATAR = new Set<ChatItem["type"]>(["sources", "file", "task_time"]);

function renderItem(
  item: ChatItem,
  { onUpdateItem, onToolDecision, onContinue, continueChoices, cost, working, canManage, conversationId, onSend, carryOn, interim, canWrite = true }: Handlers,
): ReactNode {
  const cardProps = { canManage, conversationId, onSend, busy: working, onUpdate: (patch: Partial<ChatItem>) => onUpdateItem(item.id, patch) };
  switch (item.type) {
    case "progress":
      return <ProgressBlock item={item} />;
    case "sources":
      return <SourcesRow item={item} />;
    case "answer":
      return <AnswerView item={item} />;
    case "file":
      return <FileCard item={item} />;
    case "approval":
      return <ApprovalCard item={item} onChange={(patch) => onUpdateItem(item.id, patch)} />;
    case "error":
      return <ErrorMessage item={item} onContinue={carryOn} />;
    case "text":
      return <TextReply item={item} />;
    case "markdown":
      return interim ? (
        <Clamped maxHeight={220} fadeClassName="from-background" label="update">
          <MarkdownReply text={item.text} />
        </Clamped>
      ) : (
        <MarkdownReply text={item.text} />
      );
    case "tool_approval":
      return (
        <ToolApprovalCard item={item} canTrust={canManage} onDecide={(allow, trust) => onToolDecision(item.id, item.toolUseId, allow, trust)} onUpdate={(patch) => onUpdateItem(item.id, patch)} />
      );
    case "connect_request":
      return <ConnectRequestCard item={item} {...cardProps} />;
    case "key_request":
      return <KeyRequestCard item={item} {...cardProps} />;
    case "google_app_request":
      return <GoogleAppCard item={item} {...cardProps} />;
    case "db_request":
      return <DatabaseRequestCard item={item} {...cardProps} />;
    case "vercel_request":
      return <VercelRequestCard item={item} {...cardProps} />;
    case "hostinger_request":
      return <HostingerRequestCard item={item} {...cardProps} />;
    case "github_request":
      return <GitHubRequestCard item={item} {...cardProps} />;
    case "whatsapp_request":
      return <WhatsAppRequestCard item={item} {...cardProps} />;
    case "cloudflare_request":
      return <CloudflareRequestCard item={item} {...cardProps} />;
    case "heyreach_request":
      return <HeyReachRequestCard item={item} {...cardProps} />;
    case "n8n_request":
      return <N8nRequestCard item={item} {...cardProps} canWrite={canWrite} />;
    case "oauth_app_request":
      return <OAuthAppCard item={item} {...cardProps} />;
    case "choices":
      return <ChoicesCard item={item} conversationId={conversationId} onUpdate={cardProps.onUpdate} onSend={onSend} busy={working} canPick={canWrite} />;
    case "budget_paused":
      return <BudgetPausedCard item={item} cost={cost} busy={working} choices={continueChoices} onContinue={(addCents) => onContinue(item.id, addCents)} />;
    case "deploy_progress":
      return <DeployProgressCard item={item} />;
    case "copy_progress":
      return <CopyProgressCard item={item} />;
    case "task_time":
      return <TaskTime item={item} />;
    case "user":
    case "handover": // shown full width, see below
      return null;
  }
}

/** Scrollable list of chat items with a "Jump to latest" button. */
export function MessageList({
  items: allItems,
  workspaceId,
  working,
  onUpdateItem,
  onToolDecision,
  onContinue,
  continueChoices,
  cost,
  onRetry,
  onCarryOn,
  canManage,
  conversationId,
  onSend,
  onEdit,
  runStartedAt,
  canWrite = true,
  focusItemId,
  focusKey,
  teamLive,
}: MessageListProps) {
  // Messages saved by older versions when the connection dropped ("Load failed"): Baba carried on
  // regardless, so they only confuse
  const items = allItems.filter((i) => i.type !== "error" || !isConnectionNoise(i.text));
  const lastUserId = [...items].reverse().find((i) => i.type === "user")?.id;
  const lastUserIndex = items.findLastIndex((i) => i.type === "user");
  // The error the latest task stopped on (when nothing came after it): it gets a Continue button
  const stoppedOn = !working && lastUserIndex >= 0 ? items.slice(lastUserIndex + 1).findLast((i) => i.type === "error") : undefined;
  const carryOnId = stoppedOn && items.slice(items.indexOf(stoppedOn) + 1).every((i) => i.type === "task_time" || i.type === "progress" || i.type === "file") ? stoppedOn.id : undefined;
  // Each task's last reply is shown in full; the updates Baba wrote before it fold up when long
  const interimIds = new Set<string>();
  let turnHasReply = false;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type === "user") turnHasReply = false;
    else if (item.type === "markdown") {
      if (turnHasReply) interimIds.add(item.id);
      turnHasReply = true;
    }
  }
  // This person's likes and dislikes in the chat, so the thumbs show after a reload
  const [feedback, setFeedback] = useState<{ conversationId: string; byItem: Record<string, FeedbackValue> }>({ conversationId, byItem: {} });
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/feedback?conversationId=${encodeURIComponent(conversationId)}`)
      .then((r) => (r.ok ? r.json() : { feedback: {} }))
      .then((data: { feedback?: Record<string, FeedbackValue> }) => {
        if (!cancelled) setFeedback({ conversationId, byItem: data.feedback ?? {} });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [conversationId]);
  const ratings = feedback.conversationId === conversationId ? feedback.byItem : {};
  const onFeedbackSaved = (itemId: string, value: FeedbackValue | null) =>
    setFeedback((prev) => {
      const byItem = { ...(prev.conversationId === conversationId ? prev.byItem : {}) };
      if (value) byItem[itemId] = value;
      else delete byItem[itemId];
      return { conversationId, byItem };
    });

  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  // Teammates' comments on Baba's messages; reloaded when a task starts or ends (sending marks them seen)
  const { comments, reload: reloadComments } = useChatComments(workspaceId ?? "", workspaceId ? conversationId : undefined, working);
  const [commentingOn, setCommentingOn] = useState<string | null>(null);

  function scrollToBottom(behavior: ScrollBehavior = "smooth") {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior });
  }

  // Start at the latest message
  useEffect(() => {
    scrollToBottom("auto");
  }, []);

  // Follow new messages, unless the user has scrolled up to read
  useEffect(() => {
    if (nearBottomRef.current) scrollToBottom();
  }, [items.length, working]);

  // Go to a message a search result points to, once it has loaded, and highlight it for a moment
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const focusDone = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!focusItemId || focusKey === undefined || focusDone.current === focusKey) return;
    const container = scrollRef.current;
    const target = container?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(focusItemId)}"]`);
    if (!container || !target) return; // not loaded yet: tried again when the messages arrive
    // On the next frame, after "start at the latest message" has run, so that doesn't undo it.
    // Marked done only once it has happened (an effect can be cleaned up and run again first).
    const frame = requestAnimationFrame(() => {
      focusDone.current = focusKey;
      nearBottomRef.current = false; // don't jump back down to the latest message
      const offset = target.getBoundingClientRect().top - container.getBoundingClientRect().top;
      container.scrollTo({ top: container.scrollTop + offset - container.clientHeight / 4, behavior: "auto" });
      setHighlighted(focusItemId);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusItemId, focusKey, items.length]);
  // The highlight fades after a moment
  useEffect(() => {
    if (!highlighted) return;
    const timer = setTimeout(() => setHighlighted(null), 2500);
    return () => clearTimeout(timer);
  }, [highlighted, focusKey]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    nearBottomRef.current = nearBottom;
    setShowJump(!nearBottom);
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-label="Conversation"
        className="relative h-full overflow-y-auto px-4 py-6 lg:px-8"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
          {items.map((item, index) => {
            const mark = (node: ReactNode) => (
              <div
                key={item.id}
                data-item-id={item.id}
                className={cn("scroll-mt-4 rounded-2xl transition-shadow duration-500", highlighted === item.id && "bg-accent/5 ring-2 ring-accent/70 ring-offset-4 ring-offset-background")}
              >
                {node}
              </div>
            );
            if (item.type === "user") {
              const editable = canWrite && onEdit && !working && item.id === lastUserId && item.text;
              return mark(<UserMessage item={item} onEdit={editable ? () => onEdit(item.text) : undefined} />);
            }
            if (item.type === "handover") return mark(<HandoverCard item={item} started={items.some((i) => i.type === "user")} />);
            const previous = items[index - 1];
            const showAvatar = !NO_AVATAR.has(item.type) || previous?.type === "user";
            return mark(
              <BabaRow showAvatar={showAvatar} className={item.type === "task_time" ? "-mt-3" : "group"}>
                {!canWrite && NEEDS_ACTION.has(item.type) ? (
                  <div>
                    <div inert className="opacity-70">
                      {renderItem(item, { onUpdateItem, onToolDecision, onContinue, continueChoices, cost, working, canManage, conversationId, onSend, interim: interimIds.has(item.id) })}
                    </div>
                    <p className="mt-1.5 text-xs text-subtle">Waiting for a member, admin or owner: viewers can&apos;t respond to this.</p>
                  </div>
                ) : (
                  renderItem(item, {
                    onUpdateItem,
                    onToolDecision,
                    onContinue,
                    continueChoices,
                    cost,
                    working,
                    canManage,
                    conversationId,
                    onSend,
                    interim: interimIds.has(item.id),
                    carryOn: canWrite && item.id === carryOnId ? onCarryOn : undefined,
                    canWrite,
                  })
                )}
                {WITH_ACTIONS.has(item.type) && (
                  <MessageActions
                    copyText={itemToPlainText(item)}
                    onRetry={canWrite ? onRetry : undefined}
                    feedback={{
                      conversationId,
                      itemId: item.id,
                      value: ratings[item.id],
                      onSaved: onFeedbackSaved,
                      message: itemToPlainText(item),
                      request: askedBefore(items, index),
                    }}
                    template={canWrite && workspaceId ? { workspaceId, request: askedBefore(items, index) } : undefined}
                    workflowHref={canWrite && askedBefore(items, index).trim() ? workflowLinkFromChat(routes.workflows, askedBefore(items, index), cost?.cents ?? 0) : undefined}
                    onComment={canWrite && workspaceId ? () => setCommentingOn(item.id) : undefined}
                    commentCount={comments.filter((c) => c.itemId === item.id).length}
                  />
                )}
                {workspaceId && WITH_ACTIONS.has(item.type) && (
                  <MessageComments
                    workspaceId={workspaceId}
                    conversationId={conversationId}
                    itemId={item.id}
                    comments={comments.filter((c) => c.itemId === item.id)}
                    canWrite={canWrite}
                    canManage={canManage}
                    open={commentingOn === item.id}
                    onClose={() => setCommentingOn(null)}
                    onChanged={reloadComments}
                  />
                )}
              </BabaRow>
            );
          })}
          {working && (
            <BabaRow>
              <TeamBoard members={teamOnTask(allItems, teamLive)} />
              <WorkingStatus items={items} startedAt={runStartedAt} />
            </BabaRow>
          )}
        </div>
      </div>

      {showJump && (
        <button
          type="button"
          onClick={() => scrollToBottom()}
          aria-label="Jump to latest message"
          className="absolute bottom-4 right-4 flex size-10 items-center justify-center rounded-full border border-border bg-surface-raised text-foreground shadow-xl transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          <ArrowDown aria-hidden="true" className="size-5" />
        </button>
      )}
    </div>
  );
}
