"use client";

import { Radio, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
  confirmBabaTool,
  fetchUndos,
  fetchModelPicks,
  fileDownloadUrl,
  fileKindFromName,
  formatBytes,
  interruptBaba,
  isConnectionError,
  resumeBaba,
  saveModelPick,
  startFreshChat,
  streamBaba,
  watchBaba,
  type StreamOptions,
} from "@/lib/baba/client";
import type { BabaStreamEvent } from "@/lib/baba/protocol";
import { applySiteFile, EMPTY_SITE, pagesOf, type LiveSite } from "@/lib/live-preview";
import { chatModelOf, parseChatModel, sameChoice, type ChatModelChoice, type ModelPicks } from "@/lib/baba/chat-models";
import {
  createConversation,
  deleteConversation,
  listRecentConversations,
  loadConversation,
  loadConversationItems,
  renameConversation,
  saveConversationItems,
} from "@/lib/data/chat-store";
import { taskOutcome } from "@/lib/baba/transcript";
import { forgetChat, readChatItems, saveChatItems, saveChatList } from "@/lib/chat/device-cache";
import { OPEN_CHAT_EVENT, type OpenChatDetail } from "@/lib/chat/open-chat";
import { readShare } from "@/lib/chat/shared-into-baba";
import { openPausedCard, settlePausedCard } from "@/lib/chat/paused";
import { titleFrom } from "@/lib/chat/title";
import { lookLikeThisPrompt } from "@/lib/chat/look-like-this";
import type { TeamLive } from "@/lib/chat/team";
import { useToast } from "@/components/ui/toast";
import { taskTimes } from "@/lib/task-time";
import type { ChatAttachment, ChatItem, Conversation, TaskOutcome } from "@/types/chat";
import { ChatHeader } from "./chat-header";
import { ShareReplayDialog } from "./share-replay";
import { Composer } from "./composer";
import { ConversationList } from "./conversation-list";
import { ModelPicker } from "./model-picker";
import { MessageList } from "./message-list";
import { NewChat } from "./new-chat";
import type { StartState } from "@/lib/data/getting-started";
import { LivePreview } from "./live-preview";
import { TalkMode } from "./talk-mode";
import { EstimateHint } from "./estimate-hint";
import { capLeftCents, capWarning } from "@/lib/cap-warning";
import { estimateBasis, estimateSentence, estimateTask, type PastTask } from "@/lib/estimate";
import { TaskDetails } from "./task-details";

/** Waits until this page is on screen and online (a locked phone or a backgrounded app can't reconnect). */
function whenVisibleAndOnline(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const ready = () => document.visibilityState === "visible" && navigator.onLine !== false;
    if (ready() || signal.aborted) return resolve();
    const check = () => {
      if (!ready() && !signal.aborted) return;
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      signal.removeEventListener("abort", check);
      resolve();
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    signal.addEventListener("abort", check);
  });
}

// Wait this long after the last change before saving a conversation's messages
const SAVE_DELAY_MS = 800;

// The Task details panel sits beside the chat from this width; below it, it opens as a sheet.
const WIDE_SCREEN_QUERY = "(min-width: 1280px)";
/** localStorage: "Don't ask me again" before big tasks. */
const NEVER_ASK_KEY = "baba.estimate.never-ask";
const LARGE_SCREEN_QUERY = "(min-width: 1024px)";
/** Whether the screen is large enough for the live preview beside the chat (so phones don't run a hidden copy). */
function subscribeLargeScreen(onChange: () => void) {
  const query = window.matchMedia(LARGE_SCREEN_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * True when the latest message's task has no "Completed in …" line yet, so it may still be running
 * (Baba can write a reply mid-task, e.g. "I've asked the Website Builder…", and then carry on).
 * Only for messages that record when they were sent: older chats never got the line.
 */
function awaitingFinish(items: ChatItem[]) {
  const at = items.findLastIndex((i) => i.type === "user");
  const lastUser = items[at];
  return lastUser?.type === "user" && Boolean(lastUser.sentAt) && !items.slice(at + 1).some((i) => i.type === "task_time");
}

/** When the latest message was sent, so a task we catch up on is timed from its start. */
function lastSentAt(items: ChatItem[]) {
  const lastUser = [...items].reverse().find((i) => i.type === "user");
  return lastUser?.type === "user" && lastUser.sentAt ? lastUser.sentAt : Date.now();
}

type AskBabaProps = {
  /** The workspace's recent conversations (messages load when one is opened). */
  initialConversations: Conversation[];
  workspaceId: string;
  userId: string;
  /** Viewers can read conversations but not give Baba tasks. */
  canWrite: boolean;
  /** Owners and admins can connect tools from the chat. */
  canManage: boolean;
  /** Open this conversation straight away (from ?c= links on other pages). */
  initialActiveId?: string;
  /** Pre-filled message (from a workflow's "Run now"). */
  initialPrompt?: string;
  /** The workflow being run, so its task is linked to it. */
  workflowId?: string;
  /** Connected tools and first steps, for the getting-started checklist and task ideas. */
  startState?: StartState;
  /** What Baba runs on when no model is picked, e.g. "Sonnet 5.5 · Medium". */
  defaultModel?: string;
  /** The models picked here, kept on the server so they follow you to your other devices. */
  initialPicks?: ModelPicks;
  /** What Continue may add to a chat paused at its cap, in cents, smallest first. */
  continueChoices?: number[];
  /** A new chat's spending cap, in cents (for the warning before a costly request). */
  chatCapCents?: number;
};

// The model picked for new chats, remembered in this browser
const MODEL_KEY = "baba.chat-model";
function readModelChoice(): ChatModelChoice | null {
  try {
    const raw = window.localStorage.getItem(MODEL_KEY);
    return raw ? parseChatModel(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
function saveModelChoice(choice: ChatModelChoice | null) {
  try {
    if (choice) window.localStorage.setItem(MODEL_KEY, JSON.stringify(choice));
    else window.localStorage.removeItem(MODEL_KEY);
  } catch {
    // Private window or storage turned off: the pick lasts until the page is closed
  }
}

// Models picked for chats that have started, by chat, until their next message switches them
// (so a refresh doesn't lose a pick): { [conversationId]: choice, null for Baba's usual setting }
const NEXT_MODELS_KEY = "baba.chat-next-models";
function readNextModels(): Record<string, ChatModelChoice | null> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(NEXT_MODELS_KEY) ?? "{}") as Record<string, unknown>;
    const out: Record<string, ChatModelChoice | null> = {};
    for (const [id, value] of Object.entries(raw ?? {})) {
      if (!/^[\w-]{1,80}$/.test(id)) continue;
      const choice = parseChatModel(value);
      if (choice || value === null) out[id] = choice;
    }
    return out;
  } catch {
    return {};
  }
}
function saveNextModels(picks: Record<string, ChatModelChoice | null>) {
  try {
    // The latest 50 chats are plenty
    const entries = Object.entries(picks).slice(-50);
    if (entries.length) window.localStorage.setItem(NEXT_MODELS_KEY, JSON.stringify(Object.fromEntries(entries)));
    else window.localStorage.removeItem(NEXT_MODELS_KEY);
  } catch {
    // Private window or storage turned off: the pick lasts until the page is closed
  }
}

/**
 * The Ask Baba screen. Holds the conversations and the chat state on the client.
 * Messages go to our /api/baba routes, which talk to Claude Managed Agents.
 * Conversations and their messages are saved to the database as they change.
 */
export function AskBaba({
  initialConversations,
  workspaceId,
  userId,
  canWrite,
  canManage,
  initialActiveId,
  initialPrompt,
  workflowId,
  startState,
  defaultModel = "Sonnet 5.5 · Medium",
  initialPicks,
  continueChoices,
  chatCapCents,
}: AskBabaProps) {
  const router = useRouter();
  const [conversations, setConversations] = useState<Conversation[]>(initialConversations);
  const { toast, showToast } = useToast();
  const [activeId, setActiveId] = useState<string | null>(
    initialActiveId && initialConversations.some((c) => c.id === initialActiveId) ? initialActiveId : null,
  );
  const [draft, setDraft] = useState(initialPrompt ?? "");
  // Picks are kept on the server (they follow you to your other devices) once its table exists;
  // until then this browser keeps them, as before
  const picksOnServer = initialPicks?.available === true;
  const [modelChoice, setModelChoice] = useState<ChatModelChoice | null>(picksOnServer ? (initialPicks.newChats ?? null) : null);
  // A model picked for a chat that has started, by chat: used from its next message
  const [nextModel, setNextModel] = useState<Record<string, ChatModelChoice | null>>(picksOnServer ? initialPicks.chats : {});
  /** Goes up with each pick made here, so an older answer from the server never undoes a newer pick. */
  const pickVersion = useRef(0);
  /** Saves a pick on the server; if that fails, this browser remembers it instead (and says so). */
  function storePick(input: { conversationId?: string; pick: ChatModelChoice | null | undefined }) {
    if (!picksOnServer) return;
    saveModelPick(workspaceId, input).catch(() => {
      // Kept in this browser instead (moved to the server the next time the page loads)
      if (input.conversationId) {
        const local = readNextModels();
        delete local[input.conversationId];
        if (input.pick !== undefined) local[input.conversationId] = input.pick;
        saveNextModels(local);
      } else if (input.pick !== undefined) saveModelChoice(input.pick);
      showToast("Couldn't save the model on the server, so it's kept in this browser for now.");
    });
  }
  // Read after the first render, so the server's page and the browser's first render match
  useEffect(() => {
    const timer = setTimeout(() => {
      const localChoice = readModelChoice();
      const localNext = readNextModels();
      if (!picksOnServer) {
        setModelChoice(localChoice);
        setNextModel(localNext);
        return;
      }
      // Picks this browser kept before they were saved on the server: move them there, once
      if (initialPicks.newChats === undefined && localChoice) {
        setModelChoice(localChoice);
        storePick({ pick: localChoice });
      }
      const moved = Object.entries(localNext).filter(([id]) => !(id in initialPicks.chats) && initialConversations.some((c) => c.id === id));
      if (moved.length) {
        setNextModel((prev) => ({ ...Object.fromEntries(moved), ...prev }));
        for (const [id, pick] of moved) storePick({ conversationId: id, pick });
      }
      saveModelChoice(null);
      saveNextModels({});
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on the first render
  }, []);
  // Picks made on another device: fetched again when you come back to the app or open another chat
  useEffect(() => {
    if (!picksOnServer) return;
    let cancelled = false;
    const refresh = async () => {
      const version = pickVersion.current;
      const picks = await fetchModelPicks(workspaceId);
      if (cancelled || !picks?.available || version !== pickVersion.current) return;
      setModelChoice(picks.newChats ?? null);
      setNextModel(picks.chats);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    if (activeId) void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [picksOnServer, workspaceId, activeId]);
  function changeModel(choice: ChatModelChoice | null) {
    pickVersion.current += 1;
    setModelChoice(choice);
    if (picksOnServer) storePick({ pick: choice });
    else saveModelChoice(choice);
  }
  /**
   * Changes a pending pick for a chat that has started (undefined: none). `save: false` when the
   * server already knows (a message just used it).
   */
  function setChatPick(chatId: string, choice: ChatModelChoice | null | undefined, { save = true } = {}) {
    pickVersion.current += 1;
    setNextModel((prev) => {
      const next = { ...prev };
      delete next[chatId];
      if (choice !== undefined) next[chatId] = choice;
      if (!picksOnServer) saveNextModels(next);
      return next;
    });
    if (picksOnServer && save) storePick({ conversationId: chatId, pick: choice });
  }
  // Only the first message after "Run now" belongs to the workflow
  const [pendingWorkflow, setPendingWorkflow] = useState(workflowId);
  // This page stays alive in the background after you leave it, so a new "Ask Baba to…" link or
  // "Run now" arrives as new props, not a fresh page: start a new chat with it
  const [linkSeen, setLinkSeen] = useState({ prompt: initialPrompt, workflow: workflowId });
  if (linkSeen.prompt !== initialPrompt || linkSeen.workflow !== workflowId) {
    setLinkSeen({ prompt: initialPrompt, workflow: workflowId });
    if (initialPrompt || workflowId) {
      setDraft(initialPrompt ?? "");
      setPendingWorkflow(workflowId);
      setActiveId(null);
    }
  }
  // Conversations with a task in progress (each keeps running in the background when you switch)
  const [runningIds, setRunningIds] = useState<ReadonlySet<string>>(new Set());
  /** This device's copy of a chat's messages, shown while the real ones load (see lib/chat/device-cache). */
  const [previews, setPreviews] = useState<ReadonlyMap<string, ChatItem[]>>(new Map());

  const [taskPanelOpen, setTaskPanelOpen] = useState(true); // wide screens
  const [taskSheetOpen, setTaskSheetOpen] = useState(false); // small screens
  const [conversationsSheetOpen, setConversationsSheetOpen] = useState(false);
  /** Website files Baba wrote in each chat (this visit only), for the live preview. */
  const [liveSites, setLiveSites] = useState<ReadonlyMap<string, LiveSite>>(new Map());
  const [livePanelOpen, setLivePanelOpen] = useState(true); // large screens
  const [liveSheetOpen, setLiveSheetOpen] = useState(false); // small screens
  /** The workspace's recent finished tasks, for guessing a new task's time and cost. */
  const [pastTasks, setPastTasks] = useState<PastTask[]>([]);
  /** "Don't ask me again" before big tasks (this device). */
  const [neverAskBig, setNeverAskBig] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(NEVER_ASK_KEY) === "1";
    } catch {
      return false;
    }
  });
  /** What each specialist is doing now, per chat (this visit only), for the team board. */
  const [teamLive, setTeamLive] = useState<ReadonlyMap<string, TeamLive>>(new Map());
  /** Talk mode: a hands-free spoken conversation with Baba. */
  const [talkOpen, setTalkOpen] = useState(false);

  const runsRef = useRef(new Map<string, AbortController>());
  /** When each running task started (for the live timer under it). */
  const [runStarts, setRunStarts] = useState(() => new Map<string, number>());
  /** Conversations whose task was stopped with the Stop button (not just left by changing page). */
  const stoppedRef = useRef(new Set<string>());
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const active = conversations.find((c) => c.id === activeId) ?? null;
  const liveSite = active ? liveSites.get(active.id) : undefined;
  const hasLive = Boolean(liveSite && pagesOf(liveSite.files).length > 0);
  /** The live preview is beside the chat (large screens). */
  const liveShown = hasLive && livePanelOpen;
  const largeScreen = useSyncExternalStore(subscribeLargeScreen, () => window.matchMedia(LARGE_SCREEN_QUERY).matches, () => false);
  /** Whether the conversation on screen has a task in progress. */
  const working = active ? runningIds.has(active.id) : false;
  // Baba is only waiting for an OK: a new message can be sent instead (it skips the card, see send)
  const waitingForCard = working && Boolean(active?.items.some((i) => i.type === "tool_approval" && i.status === "pending"));

  // Past tasks for the estimate: on opening, and again whenever every task has finished
  const allIdle = runningIds.size === 0;
  useEffect(() => {
    if (!canWrite || !allIdle) return;
    let gone = false;
    fetch("/api/baba/estimate", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { tasks: [] }))
      .then((data: { tasks?: PastTask[] }) => !gone && setPastTasks(Array.isArray(data.tasks) ? data.tasks : []))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [canWrite, allIdle, workspaceId]);
  const typed = useDeferredValue(draft);
  const estimate = useMemo(() => (canWrite && !working ? estimateTask(typed, pastTasks) : null), [canWrite, working, typed, pastTasks]);
  // While a chat's messages load, this device's copy of them (read-only until the real ones arrive)
  const preview = active && !active.loaded ? previews.get(active.id) : undefined;
  const shownItems = active ? (preview ? [...preview, ...active.items] : active.items) : [];
  // A chat that has started (or is starting) runs on the model of its last message that set one
  // (null: Baba's usual setting), read from the messages on screen, so the model button is right
  // while they load too. A model picked for it here is used from its next message.
  const chatModel = active ? chatModelOf(shownItems) : null;
  const chatStarted = active && (active.sessionId || working) ? { choice: chatModel, next: active.id in nextModel ? nextModel[active.id] : undefined } : null;
  // The model this message will run on (a pending switch, the chat's model, or the pick for new chats)
  const sendModel = chatStarted ? (chatStarted.next !== undefined ? chatStarted.next : chatStarted.choice) : modelChoice;
  // Likely to cost more than the chat has left before its spending cap? Say so before sending
  const capWarn = estimate
    ? capWarning(estimate, capLeftCents(active, chatCapCents), sendModel?.model === "claude-haiku-5-5" ? undefined : "Haiku 5.5")
    : null;

  // A chat paused at its spending cap always shows the card with Continue, however it got paused
  // (e.g. while the app was closed, when only Baba's server was following the task)
  const needsPausedCard = Boolean(active?.loaded && active.paused && !working && !openPausedCard(active.items));
  useEffect(() => {
    if (needsPausedCard && activeId) pauseProgress(activeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pauseProgress only updates state
  }, [needsPausedCard, activeId]);

  function markRunning(id: string, running: boolean) {
    setRunningIds((prev) => {
      const next = new Set(prev);
      if (running) next.add(id);
      else next.delete(id);
      return next;
    });
    // This tab now knows better than the last server check (which said running / waiting for your OK)
    if (!running) setConversations((prev) => (prev.some((c) => c.id === id && c.liveStatus) ? prev.map((c) => (c.id === id ? { ...c, liveStatus: undefined } : c)) : prev));
  }

  /** What each live task is following (to pick it up again after the page was hidden). */
  const runInfoRef = useRef(new Map<string, { progressId: string; startedAt: number; sessionId?: string }>());
  /** Tasks we stopped listening to because the page was left; nothing was finished or stopped. */
  const detachedRef = useRef(new Map<string, { progressId: string; startedAt: number; sessionId?: string }>());
  const runBabaRef = useRef<typeof runBaba | null>(null);
  useEffect(() => {
    runBabaRef.current = runBaba;
  });

  // Leaving the page (or switching to another page, which keeps this one hidden) only stops listening:
  // the task carries on with Claude. Coming back follows it again and catches up on what happened.
  useEffect(() => {
    const runs = runsRef.current;
    const detached = detachedRef.current;
    const runInfo = runInfoRef.current;
    detached.forEach((info, id) => {
      detached.delete(id);
      void runBabaRef.current?.(id, info.sessionId, (options) => watchBaba(id, options), info.progressId, info.startedAt);
    });
    return () => {
      runs.forEach((controller, id) => {
        const info = runInfo.get(id);
        if (info) detached.set(id, info);
        runs.delete(id);
        controller.abort();
      });
    };
  }, []);

  // ---- Keeping the list fresh ----
  // Conversations can be created elsewhere (scheduled workflows, teammates, other tabs):
  // re-check every 30 seconds and whenever this tab comes back into view.
  const activeRef = useRef(activeId);
  useEffect(() => {
    activeRef.current = activeId;
  }, [activeId]);
  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      if (document.visibilityState !== "visible") return;
      let latest: Conversation[];
      try {
        latest = await listRecentConversations(workspaceId);
      } catch {
        return; // offline for a moment; try again next time
      }
      if (cancelled) return;
      setConversations((prev) => {
        const byId = new Map(prev.map((c) => [c.id, c]));
        const merged = latest.map((fresh) => {
          const mine = byId.get(fresh.id);
          if (!mine) return fresh;
          // The open conversation (or one with unsaved local changes) keeps what's on screen
          if (mine.id === activeRef.current || !mine.loaded) return { ...mine, title: fresh.title, updatedAt: mine.updatedAt > fresh.updatedAt ? mine.updatedAt : fresh.updatedAt, cost: fresh.cost ?? mine.cost, paused: fresh.paused, liveStatus: fresh.liveStatus };
          // Changed elsewhere since we loaded it: reload its messages when it's next opened
          return fresh.updatedAt > mine.updatedAt ? fresh : { ...mine, liveStatus: fresh.liveStatus };
        });
        const freshIds = new Set(latest.map((c) => c.id));
        // Keep local conversations the server didn't return (brand new, or older than the latest 50)
        const extra = prev.filter((c) => !freshIds.has(c.id));
        return [...merged, ...extra].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      });
    }
    const timer = setInterval(() => void refresh(), 30_000);
    const onVisible = () => void refresh();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [workspaceId]);

  // ---- Saving to the database ----

  // What was last saved for each item (by item id), so only changes are sent
  const savedRef = useRef(new Map<string, string>());
  const [saveError, setSaveError] = useState(false);
  // Saves that failed are tried again by themselves (not only with the next change): bumping this
  // re-runs the save below. A failed save waits 2 s, 4 s, 8 s… (at most a minute) before the next try.
  const [saveRetry, setSaveRetry] = useState(0);
  const saveFailuresRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // Back online, or the app back on screen (iPhone stops requests while it's in the background)
    const retryNow = () => {
      if (saveFailuresRef.current > 0 && document.visibilityState === "visible") setSaveRetry((n) => n + 1);
    };
    window.addEventListener("online", retryNow);
    document.addEventListener("visibilitychange", retryNow);
    return () => {
      window.removeEventListener("online", retryNow);
      document.removeEventListener("visibilitychange", retryNow);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      for (const c of conversations) {
        // Viewers can't save; in someone else's chat a member may add items but not change saved ones
        if (!c.loaded || !canWrite || c.isSample) continue;
        const mayEdit = canManage || !c.createdBy || c.createdBy === userId;
        const changed = c.items.filter((item) => {
          const saved = savedRef.current.get(item.id);
          return saved !== JSON.stringify(item) && (mayEdit || saved === undefined);
        });
        if (changed.length === 0) continue;
        const snapshot = changed.map((item) => [item.id, JSON.stringify(item)] as const);
        saveConversationItems(c.id, workspaceId, changed)
          .then(() => {
            snapshot.forEach(([id, json]) => savedRef.current.set(id, json));
            saveFailuresRef.current = 0;
            setSaveError(false);
          })
          .catch((error) => {
            const failures = ++saveFailuresRef.current;
            // A dropped connection ("Load failed" on iPhone when the app goes to the background) is
            // normal and fixed by trying again: only report it if it keeps failing while online.
            const dropped = isConnectionError(error);
            if (!dropped || (failures === 6 && navigator.onLine)) console.error("Saving the conversation failed", error);
            else console.warn("Saving the conversation failed; trying again", error);
            // One quick failure isn't worth a warning on screen
            if (failures >= 2 || !dropped) setSaveError(true);
            if (!retryTimerRef.current) {
              retryTimerRef.current = setTimeout(
                () => {
                  retryTimerRef.current = null;
                  setSaveRetry((n) => n + 1);
                },
                Math.min(60_000, 2000 * 2 ** Math.min(failures - 1, 5)),
              );
            }
          });
      }
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [conversations, workspaceId, canWrite, canManage, userId, saveRetry]);

  // ---- This device's copy, so Ask Baba opens instantly next time (lib/chat/device-cache) ----
  useEffect(() => {
    const timer = setTimeout(() => saveChatList(userId, workspaceId, conversations), 1000);
    return () => clearTimeout(timer);
  }, [conversations, userId, workspaceId]);
  const activeToKeep = active?.loaded && !active.isSample ? active : null;
  useEffect(() => {
    if (!activeToKeep) return;
    const { id, items } = activeToKeep;
    const timer = setTimeout(() => void saveChatItems(userId, workspaceId, id, items), 1000);
    return () => clearTimeout(timer);
  }, [activeToKeep, userId, workspaceId]);

  /** Marks items as already saved (they just came from the database). */
  function rememberSaved(items: ChatItem[]) {
    items.forEach((item) => savedRef.current.set(item.id, JSON.stringify(item)));
  }

  // ---- Conversation helpers ----

  function updateConversation(id: string, update: (c: Conversation) => Conversation) {
    setConversations((prev) => prev.map((c) => (c.id === id ? update(c) : c)));
  }

  function appendItems(id: string, items: ChatItem[]) {
    updateConversation(id, (c) => ({ ...c, items: [...c.items, ...items], updatedAt: new Date().toISOString() }));
  }

  function updateItem(itemId: string, patch: Partial<ChatItem>) {
    if (!activeId) return;
    updateConversation(activeId, (c) => ({
      ...c,
      items: c.items.map((item) => (item.id === itemId ? ({ ...item, ...patch } as ChatItem) : item)),
    }));
  }

  /** The Stop button: stops the task in the conversation on screen. */
  async function stop(id = activeId) {
    if (!id) return;
    const controller = runsRef.current.get(id);
    if (controller) {
      // Tell Claude to stop the task; only stop listening once it has (otherwise it would carry on unseen)
      try {
        await interruptBaba(id);
      } catch (error) {
        updateConversation(id, (c) => ({
          ...c,
          items: [...c.items, { id: `stop-error-${Date.now()}`, type: "error", text: `Baba couldn't be stopped, so it's still working: ${error instanceof Error ? error.message : String(error)} Try Stop again.` }],
        }));
        return;
      }
      stoppedRef.current.add(id);
      controller.abort();
      runsRef.current.delete(id);
    }
    markRunning(id, false);
  }

  // ---- Talking to Baba ----

  /** Adds or updates a step in this turn's progress block. */
  function upsertStep(conversationId: string, progressId: string, event: Extract<BabaStreamEvent, { type: "step" }>) {
    updateConversation(conversationId, (c) => {
      const step = { id: event.id, label: event.label, detail: event.detail, agent: event.agent, status: event.status };
      const exists = c.items.some((i) => i.id === progressId);
      const items: ChatItem[] = exists
        ? c.items.map((i) => {
            if (i.id !== progressId || i.type !== "progress") return i;
            const has = i.steps.some((st) => st.id === step.id);
            return { ...i, steps: has ? i.steps.map((st) => (st.id === step.id ? step : st)) : [...i.steps, step] };
          })
        : [...c.items, { id: progressId, type: "progress", title: "Working on it", steps: [step] }];
      return { ...c, items };
    });
  }

  /** Marks this turn's progress block as finished. */
  function finishProgress(conversationId: string, progressId: string) {
    updateConversation(conversationId, (c) => ({
      ...c,
      items: c.items.map((i) =>
        i.id === progressId && i.type === "progress"
          ? {
              ...i,
              title: "Done",
              steps: i.steps.map((st) => (st.status === "failed" ? st : { ...st, status: "done" as const })),
            }
          : i,
      ),
    }));
  }

  /** Changes the title of this turn's progress block (its steps stay as they are). */
  function titleProgress(conversationId: string, progressId: string, title: string) {
    updateConversation(conversationId, (c) => ({
      ...c,
      items: c.items.map((i) => (i.id === progressId && i.type === "progress" ? { ...i, title } : i)),
    }));
  }

  /**
   * Marks this turn's progress block as paused at the spending cap and shows the card with
   * Continue (once: a chat that already shows the card doesn't get a second one).
   * Without a progress id, the latest message's progress block.
   */
  function pauseProgress(conversationId: string, progressId?: string) {
    updateConversation(conversationId, (c) => {
      const afterLastMessage = c.items.slice(c.items.findLastIndex((i) => i.type === "user") + 1);
      const target = progressId ?? afterLastMessage.findLast((i) => i.type === "progress")?.id;
      const items = c.items.map((i) =>
        i.id === target && i.type === "progress"
          ? {
              ...i,
              title: "Paused at spending cap",
              steps: i.steps.map((st) => (st.status === "running" ? { ...st, status: "pending" as const } : st)),
            }
          : i,
      );
      return {
        ...c,
        paused: true,
        items: openPausedCard(items) ? items : [...items, { id: crypto.randomUUID(), type: "budget_paused", status: "paused" }],
      };
    });
  }

  /**
   * Runs one turn of Baba and shows its progress.
   * `open` starts the request: a new message, or "Continue" after the spending cap.
   */
  async function runBaba(
    conversationId: string,
    sessionId: string | undefined,
    open: (options: StreamOptions) => Promise<void>,
    /** Continue an existing progress block (after "Continue") instead of starting a new one. */
    existingProgressId?: string,
    /** When the task started, if before now (catching up on a task that was already running). */
    startedAt = Date.now(),
  ) {
    // Already following this conversation: don't start a second listener
    if (runsRef.current.has(conversationId)) return;
    const controller = new AbortController();
    runsRef.current.set(conversationId, controller);
    stoppedRef.current.delete(conversationId);
    setRunStarts((prev) => new Map(prev).set(conversationId, startedAt));
    markRunning(conversationId, true);
    // How the task ended, for the "Completed in …" line under it (none while it waits for an OK)
    let outcome: TaskOutcome | null = null;
    let hadError = false;
    // When the servers say the task started and ended: both from server clocks, so a computer whose
    // clock is a minute off can't shrink the time (and catching up later keeps the real times)
    let endedAt: number | undefined;
    let serverStartedAt: number | undefined;
    const progressId = existingProgressId ?? crypto.randomUUID();
    let currentSessionId = sessionId;
    const info = { progressId, startedAt, sessionId };
    runInfoRef.current.set(conversationId, info);
    /** Aborted because the page was left (not the Stop button): the task is still running elsewhere. */
    const detachedFromPage = () => controller.signal.aborted && !stoppedRef.current.has(conversationId) && runsRef.current.get(conversationId) !== controller;
    let pausedAtCap = false;
    // Stopped until someone approves a step (the server picks the task up again then)
    let waitingForOk = false;
    let gotDone = false;
    // Approvals already shown in this chat (a reconnect replays them)
    const seenApprovals = new Set(
      (conversations.find((c) => c.id === conversationId)?.items ?? []).flatMap((i) =>
        i.type === "tool_approval" ? [i.toolUseId] : [],
      ),
    );

    function handle(event: BabaStreamEvent) {
      switch (event.type) {
        case "session":
          currentSessionId = event.sessionId;
          info.sessionId = event.sessionId;
          updateConversation(conversationId, (c) => ({ ...c, sessionId: event.sessionId }));
          break;
        case "step":
          upsertStep(conversationId, progressId, event);
          break;
        case "message":
          // Replays after a reconnect can repeat events, so skip ones already shown
          updateConversation(conversationId, (c) =>
            c.items.some((i) => i.id === event.id)
              ? c
              : { ...c, items: [...c.items, { id: event.id, type: "markdown", text: event.text }] },
          );
          break;
        case "approval":
          if (seenApprovals.has(event.toolUseId)) break;
          seenApprovals.add(event.toolUseId);
          {
            const card: ChatItem = {
              id: crypto.randomUUID(),
              type: "tool_approval",
              toolUseId: event.toolUseId,
              toolName: event.toolName,
              summary: event.summary,
              status: "pending",
              ...(event.trust ? { trust: event.trust } : {}),
              ...(event.secondPerson ? { secondPerson: event.secondPerson } : {}),
            };
            // A card for this step may already be in the chat (loaded after this run started): never twice
            updateConversation(conversationId, (c) =>
              c.items.some((i) => i.type === "tool_approval" && i.toolUseId === event.toolUseId)
                ? c
                : { ...c, items: [...c.items, card], updatedAt: new Date().toISOString() },
            );
          }
          break;
        case "team_activity":
          setTeamLive((prev) => {
            const now = prev.get(conversationId) ?? {};
            if (now[event.thread]?.label === event.label) return prev;
            return new Map(prev).set(conversationId, { ...now, [event.thread]: { agent: event.agent, label: event.label } });
          });
          break;
        case "site_file":
          setLiveSites((prev) => {
            const site = prev.get(conversationId) ?? EMPTY_SITE;
            const next = applySiteFile(site, event);
            return next === site ? prev : new Map(prev).set(conversationId, next);
          });
          break;
        case "deploy_progress": {
          const itemId = `deploy-${event.id}`;
          const card: ChatItem = { id: itemId, type: "deploy_progress", toolUseId: event.id, progress: event.progress };
          updateConversation(conversationId, (c) => {
            const existing = c.items.find((i) => i.id === itemId);
            if (!existing) return { ...c, items: [...c.items, card] };
            // A replay can bring an older update: keep the newest
            if (existing.type === "deploy_progress" && existing.progress.updatedAt > event.progress.updatedAt) return c;
            return { ...c, items: c.items.map((i) => (i.id === itemId ? card : i)) };
          });
          break;
        }
        case "copy_progress": {
          const itemId = `copy-${event.id}`;
          const card: ChatItem = { id: itemId, type: "copy_progress", toolUseId: event.id, progress: event.progress };
          updateConversation(conversationId, (c) => {
            const existing = c.items.find((i) => i.id === itemId);
            if (!existing) return { ...c, items: [...c.items, card] };
            // A replay can bring an older update: keep the newest
            if (existing.type === "copy_progress" && existing.progress.updatedAt > event.progress.updatedAt) return c;
            return { ...c, items: c.items.map((i) => (i.id === itemId ? card : i)) };
          });
          break;
        }
        case "choices": {
          const itemId = `choices-${event.id}`;
          const card: ChatItem = { id: itemId, type: "choices", question: event.question, options: event.options };
          updateConversation(conversationId, (c) => (c.items.some((i) => i.id === itemId) ? c : { ...c, items: [...c.items, card] }));
          break;
        }
        case "connect_request":
        case "google_app_request":
        case "db_request":
        case "vercel_request":
        case "hostinger_request":
        case "github_request":
        case "whatsapp_request":
        case "cloudflare_request":
        case "heyreach_request":
        case "n8n_request":
        case "oauth_app_request":
        case "key_request": {
          const itemId = `${event.type}-${event.id}`;
          const item: ChatItem =
            event.type === "oauth_app_request"
              ? {
                  id: itemId,
                  type: "oauth_app_request",
                  service: event.service,
                  serviceName: event.serviceName,
                  redirectUri: event.redirectUri,
                  consoleUrl: event.consoleUrl,
                  steps: event.steps,
                  reason: event.reason,
                  status: "pending",
                  ...(event.access ? { access: event.access } : {}),
                }
              : event.type === "db_request"
              ? { id: itemId, type: "db_request", engine: event.engine, reason: event.reason, status: "pending" }
              : event.type === "hostinger_request"
              ? { id: itemId, type: "hostinger_request", reason: event.reason, status: "pending" }
              : event.type === "github_request"
              ? { id: itemId, type: "github_request", reason: event.reason, status: "pending" }
              : event.type === "whatsapp_request"
              ? { id: itemId, type: "whatsapp_request", reason: event.reason, status: "pending" }
              : event.type === "cloudflare_request"
              ? { id: itemId, type: "cloudflare_request", reason: event.reason, status: "pending" }
              : event.type === "n8n_request"
              ? { id: itemId, type: "n8n_request", reason: event.reason, status: "pending", ...(event.credential ? { credential: event.credential } : {}) }
              : event.type === "heyreach_request"
              ? { id: itemId, type: "heyreach_request", reason: event.reason, status: "pending", ...(event.org ? { org: true } : {}), ...(event.linkedin ? { linkedin: event.linkedin } : {}) }
              : event.type === "vercel_request"
              ? { id: itemId, type: "vercel_request", mode: event.mode, reason: event.reason, project: event.project, variables: event.variables, status: "pending" }
              : event.type === "connect_request"
              ? { id: itemId, type: "connect_request", service: event.service, reason: event.reason, status: "pending", access: event.access }
              : event.type === "google_app_request"
                ? { id: itemId, type: "google_app_request", redirectUri: event.redirectUri, reason: event.reason, status: "pending", access: event.access }
                : {
                  id: itemId,
                  type: "key_request",
                  serviceName: event.serviceName,
                  apiHost: event.apiHost,
                  headerName: event.headerName,
                  headerPrefix: event.headerPrefix,
                  queryParam: event.queryParam,
                  instructions: event.instructions,
                  status: "pending",
                };
          updateConversation(conversationId, (c) => (c.items.some((i) => i.id === itemId) ? c : { ...c, items: [...c.items, item] }));
          break;
        }
        case "files":
          updateConversation(conversationId, (c) => {
            const known = new Set(c.items.flatMap((i) => (i.type === "file" ? [i.file.id] : [])));
            const added: ChatItem[] = event.files
              .filter((f) => !known.has(f.id))
              .map((f) => ({
                id: `file-${f.id}`,
                type: "file",
                file: {
                  id: f.id,
                  name: f.name,
                  kind: fileKindFromName(f.name),
                  sizeLabel: formatBytes(f.sizeBytes),
                  downloadUrl: fileDownloadUrl(f.id, conversationId),
                },
              }));
            return { ...c, items: [...c.items, ...added] };
          });
          break;
        case "usage":
          updateConversation(conversationId, (c) => ({
            ...c,
            cost: { cents: event.costCents, capCents: event.capCents },
          }));
          break;
        case "error":
          appendItems(conversationId, [{ id: crypto.randomUUID(), type: "error", text: event.message }]);
          hadError = true;
          break;
        case "done":
          gotDone = true;
          outcome = event.reason === "needs_approval" ? null : taskOutcome(event.reason, hadError);
          endedAt = event.at;
          serverStartedAt = event.startedAt;
          if (event.reason === "budget_reached") pausedAtCap = true;
          else if (event.reason === "needs_approval") waitingForOk = true;
          else {
            finishProgress(conversationId, progressId);
            // Ended, not at the cap: no Continue card or "paused" left over (it came back on every reload)
            updateConversation(conversationId, (c) => ({ ...c, paused: false, items: settlePausedCard(c.items) }));
          }
          break;
      }
    }

    const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";
    const options = { signal: controller.signal, onEvent: handle };

    try {
      let lastError: unknown;
      try {
        await open(options);
      } catch (error) {
        if (isAbort(error)) throw error;
        // Our server said no (e.g. signed out, over the limit): show why
        if (!isConnectionError(error)) throw error;
        lastError = error;
      }

      // The connection dropped before the task finished (the phone locked, the app went to the
      // background, the network changed): keep reconnecting quietly while it's running. Baba keeps
      // working on the server meanwhile, and the server sends the notifications, so nothing is lost.
      for (let attempt = 0; !gotDone && currentSessionId && !controller.signal.aborted; attempt++) {
        await whenVisibleAndOnline(controller.signal);
        await new Promise((resolve) => setTimeout(resolve, Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4))));
        if (controller.signal.aborted) break;
        try {
          lastError = undefined;
          await watchBaba(conversationId, options);
          attempt = -1; // it connected: the next drop starts with a short wait again
        } catch (error) {
          if (isAbort(error)) throw error;
          if (!isConnectionError(error)) throw error;
          lastError = error;
        }
      }

      if (!gotDone && controller.signal.aborted && stoppedRef.current.has(conversationId)) outcome = "stopped";
      if (!gotDone && !controller.signal.aborted && !currentSessionId && lastError) {
        // The message never reached Baba (the connection failed before it started)
        appendItems(conversationId, [{ id: crypto.randomUUID(), type: "error", text: "Your message couldn't reach Baba (no connection). Check your internet and send it again." }]);
        outcome = "failed";
      }
    } catch (error) {
      if (isAbort(error)) {
        if (stoppedRef.current.has(conversationId) && !gotDone) outcome = "stopped";
      } else {
        outcome = "failed";
        appendItems(conversationId, [
          {
            id: crypto.randomUUID(),
            type: "error",
            text: error instanceof Error ? error.message : "Something went wrong. Please try again.",
          },
        ]);
      }
    } finally {
      const leftPage = !gotDone && detachedFromPage();
      if (leftPage) {
        // Nothing finished: keep "Working on it" and pick the task up again when the page is back
        outcome = null;
      } else if (pausedAtCap) pauseProgress(conversationId, progressId);
      else if (waitingForOk) titleProgress(conversationId, progressId, "Waiting for your OK");
      else finishProgress(conversationId, progressId);
      if (runInfoRef.current.get(conversationId) === info) runInfoRef.current.delete(conversationId);
      if (outcome) {
        const finished: TaskOutcome = outcome;
        const { start, end: finishedAt } = taskTimes({ start: startedAt, end: Date.now() }, { start: serverStartedAt, end: endedAt });
        updateConversation(conversationId, (c) => {
          // One line per message and outcome, so the same chat open twice (two tabs, phone and laptop) doesn't add two
          const lastUser = c.items.findLast((i) => i.type === "user");
          const id = `task-time-${lastUser?.id ?? progressId}-${finished}`;
          const line: ChatItem = { id, type: "task_time", startedAt: start, finishedAt, outcome: finished };
          const exists = c.items.some((i) => i.id === id);
          return {
            ...c,
            updatedAt: new Date().toISOString(),
            items: exists ? c.items.map((i) => (i.id === id ? line : i)) : [...c.items, line],
          };
        });
      }
      if (!leftPage) {
        setRunStarts((prev) => {
          const next = new Map(prev);
          next.delete(conversationId);
          return next;
        });
      }
      if (runsRef.current.get(conversationId) === controller) {
        runsRef.current.delete(conversationId);
        markRunning(conversationId, false);
      }
    }
  }

  async function send(text: string, attachments: ChatAttachment[], how: { voice?: boolean } = {}) {
    if (!canWrite) return;
    // A different model picked for this chat after it started: this message switches it
    const picked = active?.sessionId && active.id in nextModel ? nextModel[active.id] : undefined;
    const switchTo = picked !== undefined && !sameChoice(picked, chatModel) ? picked : undefined;
    // What's saved in the chat: name and size only
    const userItem: ChatItem = {
      id: crypto.randomUUID(),
      type: "user",
      text,
      attachments: attachments.map(({ id, name, sizeLabel }) => ({ id, name, sizeLabel })),
      sentAt: Date.now(),
      // The model this message starts the chat on, or switches it to
      ...(switchTo !== undefined ? { model: switchTo } : !active?.sessionId && modelChoice ? { model: modelChoice } : {}),
    };
    const model = switchTo !== undefined ? switchTo : active?.sessionId ? null : modelChoice;
    const files = attachments.flatMap((a) =>
      a.upload ? [{ fileId: a.upload.fileId, token: a.upload.token, name: a.name, mimeType: a.upload.mimeType }] : [],
    );
    const notes: ChatItem[] = [];
    let conversationId = activeId;

    // A paused conversation only accepts "Continue" until its cap is raised. Your message stays in
    // the box; make sure the Continue card is there (it may be missing if the task paused while the
    // app was closed) and say so once, not once per try
    if (active?.paused) {
      pauseProgress(active.id);
      updateConversation(active.id, (c) =>
        c.items.at(-1)?.id === `paused-note-${c.id}`
          ? c
          : {
              ...c,
              items: [
                ...c.items.filter((i) => i.id !== `paused-note-${c.id}`),
                {
                  id: `paused-note-${c.id}`,
                  type: "error",
                  text: "This chat is paused at its spending cap. Press Continue to let Baba finish the task (this raises the cap), then send your message: it's kept in the box. Or start a new chat.",
                },
              ],
            },
      );
      return;
    }

    // (Talk mode leaves whatever you'd typed in the box)
    if (!how.voice) setDraft("");
    // (The server removes its copy itself once the message has switched the chat)
    if (switchTo !== undefined && active) setChatPick(active.id, undefined, { save: false });

    if (!conversationId) {
      const id = crypto.randomUUID();
      conversationId = id;
      const conversation: Conversation = {
        id,
        title: titleFrom(text, attachments),
        updatedAt: new Date().toISOString(),
        tools: [],
        items: [userItem, ...notes],
        loaded: false, // saved once the database row exists
        createdBy: userId,
      };
      setConversations((prev) => [conversation, ...prev]);
      setActiveId(id);
      try {
        await createConversation({ id, workspaceId, userId, title: conversation.title });
        updateConversation(id, (c) => ({ ...c, loaded: true }));
      } catch (error) {
        appendItems(id, [
          { id: crypto.randomUUID(), type: "error", text: error instanceof Error ? error.message : String(error) },
        ]);
        return;
      }
    } else {
      appendItems(conversationId, [userItem, ...notes]);
      // A card still waiting for an OK is replaced by this message: the server answers it as skipped
      // (lib/baba/waiting-steps), so the card says so instead of offering Approve
      if (text || files.length > 0) {
        const cardWaiting = conversations.find((c) => c.id === conversationId)?.items.some((i) => i.type === "tool_approval" && i.status === "pending");
        // Still following the chat while it waits for that OK: let go of it (not Stop: the task isn't
        // cancelled), so this message starts its own run below
        const listening = runsRef.current.get(conversationId);
        if (cardWaiting && listening) {
          const info = runInfoRef.current.get(conversationId);
          runsRef.current.delete(conversationId);
          listening.abort();
          if (info) finishProgress(conversationId, info.progressId);
        }
        updateConversation(conversationId, (c) =>
          c.items.some((i) => i.type === "tool_approval" && i.status === "pending")
            ? { ...c, items: c.items.map((i) => (i.type === "tool_approval" && i.status === "pending" ? { ...i, status: "rejected" as const, skipped: true } : i)) }
            : c,
        );
      }
    }

    if (text || files.length > 0) {
      const id = conversationId;
      const workflow = pendingWorkflow;
      setPendingWorkflow(undefined);
      const oldSessionId = active?.sessionId;
      void runBaba(id, oldSessionId, async (options) => {
        const request = {
          conversationId: id,
          text,
          workflowId: workflow,
          attachments: files,
          model,
          currentModel: chatModel,
          ...(switchTo !== undefined ? { switchModel: true } : {}),
          ...(how.voice ? { voice: true } : {}),
        };
        if (switchTo === undefined) return streamBaba(request, options);
        // Switching model: the server answers with the chat's new session once it has switched
        let switched = false;
        try {
          await streamBaba(request, {
            ...options,
            onEvent: (event) => {
              if (event.type === "session" && event.sessionId !== oldSessionId) switched = true;
              options.onEvent(event);
            },
          });
        } catch (error) {
          // The server refused before switching (e.g. Baba still working): the chat keeps its model,
          // and the pick waits for the next message
          if (!switched && !isConnectionError(error)) {
            updateConversation(id, (c) => ({
              ...c,
              items: c.items.map((i) => {
                if (i.id !== userItem.id || i.type !== "user") return i;
                const rest = { ...i };
                delete rest.model;
                return rest;
              }),
            }));
            setChatPick(id, switchTo, { save: false }); // the server kept it: the switch didn't happen
          }
          throw error;
        }
      });
    }
  }

  /** "Continue" on a conversation paused at its spending cap (from its card, or any other Continue button). */
  function continueAfterCap(itemId?: string, addCents?: number) {
    if (!active?.sessionId || working) return;
    itemId ??= openPausedCard(active.items)?.id;
    const sessionId = active.sessionId;
    // Keep updating the progress block of the task that was paused
    const pausedProgress = [...active.items].reverse().find((i) => i.type === "progress");
    updateConversation(active.id, (c) => ({
      ...c,
      paused: false,
      items: c.items.filter((i) => i.id !== `paused-note-${c.id}`).map((i) => {
        if (i.id === itemId && i.type === "budget_paused") return { ...i, status: "resumed" };
        if (i.id === pausedProgress?.id && i.type === "progress") {
          return {
            ...i,
            title: "Working on it",
            steps: i.steps.map((st) => (st.status === "pending" ? { ...st, status: "running" as const } : st)),
          };
        }
        return i;
      }),
    }));
    const id = active.id;
    void runBaba(id, sessionId, (options) => resumeBaba(id, options, addCents), pausedProgress?.id);
  }

  async function decideTool(itemId: string, toolUseId: string, allow: boolean, trust?: "hour" | "day" | "always") {
    if (!active?.sessionId) throw new Error("This conversation isn't connected to Baba.");
    const { decided, trustedUntil, trustError, undo } = await confirmBabaTool(active.id, toolUseId, allow, trust);
    // Already answered earlier: the card shows how
    const status = decided ?? (allow ? "approved" : "rejected");
    updateConversation(active.id, (c) => ({
      ...c,
      items: c.items.map((item) =>
        item.type === "tool_approval" && item.toolUseId === toolUseId ? { ...item, status, ...(trustedUntil !== undefined ? { trustedUntil } : {}), ...(undo ? { undo } : {}) } : item,
      ),
    }));
    if (trustError) showToast(`Approved, but ${trustError.charAt(0).toLowerCase()}${trustError.slice(1)}`);
    // An approved change (workspace name, team, settings…) may show elsewhere on screen
    if (status === "approved" && !decided) router.refresh();
    // Nothing is listening (e.g. a scheduled run waiting for this OK, or the page was reloaded):
    // follow Baba as it carries on
    if (!working) {
      const id = active.id;
      const progress = [...active.items].reverse().find((i) => i.type === "progress");
      if (progress?.type === "progress" && progress.title === "Waiting for your OK") titleProgress(id, progress.id, "Working on it");
      void runBaba(id, active.sessionId, (options) => watchBaba(id, options), progress?.id, lastSentAt(active.items));
    }
  }

  /** Puts each approved step's undo (from the server) on its card in this chat. */
  async function attachUndos(conversationId: string) {
    const undos = await fetchUndos(conversationId);
    if (!undos.length) return;
    const byToolUse = new Map(undos.map((u) => [u.toolUseId, u]));
    updateConversation(conversationId, (c) => ({
      ...c,
      items: c.items.map((item) => {
        const u = item.type === "tool_approval" ? byToolUse.get(item.toolUseId) : undefined;
        if (!u || item.type !== "tool_approval" || (u.status !== "available" && u.status !== "done")) return item;
        const undo = { id: u.id, label: u.label, ...(u.status === "done" ? { done: true } : {}) };
        return item.undo?.id === undo.id && !!item.undo.done === !!undo.done ? item : { ...item, undo };
      }),
    }));
  }

  /** Continue on a task that stopped on an error: Baba picks it up from where it stopped. */
  function carryOn() {
    if (!active || working) return;
    // Paused at the cap: Continue raises the cap and carries on (it used to do nothing)
    if (active.paused) return continueAfterCap();
    void send("Please carry on from where you stopped. Check what's already done and don't start again from the beginning.", []);
  }

  function retry() {
    if (!active || working) return;
    const lastUser = [...active.items].reverse().find((i) => i.type === "user");
    if (active.paused || !lastUser || lastUser.type !== "user" || !lastUser.text) return;
    const text = lastUser.text;
    const id = active.id;
    void runBaba(id, active.sessionId, (options) => streamBaba({ conversationId: id, text }, options));
  }

  // ---- Navigation between conversations ----

  const loadingIds = useRef(new Set<string>());
  function loadIfNeeded(id: string, known?: Conversation) {
    // The latest list (this can be called from an older render, e.g. a search result's event)
    const conversation = conversationsRef.current.find((c) => c.id === id) ?? known;
    if (conversation && !conversation.loaded && !loadingIds.current.has(id)) {
      loadingIds.current.add(id);
      // Show this device's copy straight away, if there is one, while the real messages load
      if (!conversation.isSample) {
        void readChatItems(userId, workspaceId, id).then((cached) => {
          if (!cached || conversationsRef.current.find((c) => c.id === id)?.loaded) return;
          setPreviews((prev) => new Map(prev).set(id, cached));
        });
      }
      loadConversationItems(id)
        .finally(() => loadingIds.current.delete(id))
        .then((items) => {
          rememberSaved(items);
          updateConversation(id, (c) => ({ ...c, items: [...items, ...c.items], loaded: true }));
          // Undo buttons for approved steps (also ones approved elsewhere, or undone since)
          if (!conversation.isSample && items.some((i) => i.type === "tool_approval" && i.status === "approved")) void attachUndos(id);
          setPreviews((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Map(prev);
            next.delete(id);
            return next;
          });
          // It was still working when we last saw it (you switched page or reloaded):
          // catch up on what happened since, and keep following it live
          // Only the latest message's own progress block (not an earlier task's)
          const lastProgress = items.slice(items.findLastIndex((i) => i.type === "user") + 1).findLast((i) => i.type === "progress");
          const last = items[items.length - 1];
          const unfinished =
            (lastProgress?.type === "progress" && lastProgress.title === "Working on it") ||
            last?.type === "user" ||
            awaitingFinish(items) ||
            // Baba's server says it's still working (e.g. it carried on by itself after an error)
            conversation.liveStatus === "running";
          if (conversation.sessionId && unfinished && !conversation.paused) {
            const sessionId = conversation.sessionId;
            void runBaba(id, sessionId, (options) => watchBaba(id, options), lastProgress?.id, lastSentAt(items));
          } else if (conversation.sessionId && conversation.paused && !openPausedCard(items)) {
            // It reached its spending cap while the app was closed: catch up on what Baba said
            // meanwhile; the Continue card is added when it's done (see the paused-chat effect)
            const sessionId = conversation.sessionId;
            void runBaba(id, sessionId, (options) => watchBaba(id, options), lastProgress?.id, lastSentAt(items));
          }
        })
        .catch((error) => {
          setPreviews((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Map(prev);
            next.delete(id);
            return next;
          });
          updateConversation(id, (c) => ({
            ...c,
            items: [{ id: `load-error-${id}`, type: "error", text: error instanceof Error ? error.message : String(error) }],
          }));
        });
    }
  }

  function selectConversation(id: string) {
    // Switching doesn't stop anything: a running task keeps going in the background
    setActiveId(id);
    setConversationsSheetOpen(false);
    loadIfNeeded(id);
    showChatInAddress(id);
  }

  /** Keeps ?c= in the address bar in step with the open chat (no page reload). */
  function showChatInAddress(id: string | null, itemId?: string) {
    handledLink.current = id ? `${id}|${itemId ?? ""}` : null;
    const url = new URL(window.location.href);
    if ((url.searchParams.get("c") ?? null) === id && (url.searchParams.get("m") ?? undefined) === itemId) return;
    if (id) url.searchParams.set("c", id);
    else url.searchParams.delete("c");
    if (itemId) url.searchParams.set("m", itemId);
    else url.searchParams.delete("m");
    window.history.replaceState(null, "", url);
  }

  // Opening a chat from a link or a search result (?c=chat&m=message): switch to it without stopping
  // anything running, load it from the database when this tab doesn't have it yet, and scroll to the
  // message. Search results for the chat that's already open use the event (the address may not change).
  const [focus, setFocus] = useState<{ itemId: string; n: number } | null>(null);
  const handledLink = useRef<string | null>(null);
  const conversationsRef = useRef(conversations);
  useEffect(() => {
    conversationsRef.current = conversations;
  });

  async function openChatAt(id: string, itemId?: string) {
    handledLink.current = `${id}|${itemId ?? ""}`;
    let row = conversationsRef.current.find((c) => c.id === id) ?? initialConversations.find((c) => c.id === id);
    if (!row) row = (await loadConversation(id).catch(() => null)) ?? undefined;
    if (!row) {
      showToast("That chat couldn't be found. It may have been deleted.");
      return;
    }
    const found = row;
    setConversations((list) => (list.some((c) => c.id === id) ? list : [found, ...list]));
    setActiveId(id);
    setConversationsSheetOpen(false);
    loadIfNeeded(id, found);
    showChatInAddress(id, itemId);
    if (itemId) setFocus((f) => ({ itemId, n: (f?.n ?? 0) + 1 }));
  }

  const searchParams = useSearchParams();
  const urlId = searchParams.get("c") ?? undefined;
  const urlItem = searchParams.get("m") ?? undefined;
  useEffect(() => {
    if (!urlId || handledLink.current === `${urlId}|${urlItem ?? ""}`) return;
    void openChatAt(urlId, urlItem);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the link changes
  }, [urlId, urlItem]);

  // Shared into Baba from another app (Android: Share → Baba, see public/sw.js): a new chat with
  // the text and files ready to send
  const shareId = searchParams.get("share") ?? undefined;
  const handledShare = useRef<string | null>(null);
  const addFilesRef = useRef<((files: File[]) => void) | null>(null);
  useEffect(() => {
    if (!shareId || handledShare.current === shareId) return;
    handledShare.current = shareId;
    void readShare(shareId).then((shared) => {
      const url = new URL(window.location.href);
      url.searchParams.delete("share");
      window.history.replaceState(null, "", url);
      if (!shared || (!shared.text && shared.files.length === 0)) {
        showToast("What you shared couldn't be opened. Please share it again.");
        return;
      }
      if (!canWrite) {
        showToast("You have view-only access to this workspace, so you can't give Baba tasks.");
        return;
      }
      setActiveId(null);
      setConversationsSheetOpen(false);
      setDraft(shared.text);
      if (shared.files.length === 0) return;
      // The new-chat message box appears on the next render: attach the files once it's there
      let tries = 0;
      const attach = () => {
        if (addFilesRef.current && tries > 1) addFilesRef.current(shared.files);
        else if (tries++ < 30) requestAnimationFrame(attach);
      };
      requestAnimationFrame(attach);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a new share arrives
  }, [shareId]);

  const openChatRef = useRef(openChatAt);
  useEffect(() => {
    openChatRef.current = openChatAt;
  });
  useEffect(() => {
    function onOpen(event: Event) {
      event.preventDefault(); // tells the sender this page handled it
      const { conversationId, itemId } = (event as CustomEvent<OpenChatDetail>).detail;
      void openChatRef.current(conversationId, itemId);
    }
    window.addEventListener(OPEN_CHAT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_EVENT, onOpen);
  }, []);

  function startNewChat() {
    setActiveId(null);
    showChatInAddress(null);
    setDraft("");
    setConversationsSheetOpen(false);
    // Wait for the new-chat screen to render, then focus its message box
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  // "Continue in a fresh chat" in progress (summarising), by chat
  const [freshFor, setFreshFor] = useState<string | null>(null);
  // "Share replay link" dialog open for the chat on screen
  const [sharing, setSharing] = useState(false);
  /** The chat on screen can carry on in a fresh chat (it has started, isn't busy, and you can write). */
  const canContinueFresh = Boolean(active?.sessionId && active.loaded && !active.isSample && canWrite && !working && !active.paused);

  /** "Continue in a fresh chat": Claude summarises this chat, and a new chat starts from the summary. */
  async function continueInFreshChat() {
    if (!active || !canContinueFresh || freshFor) return;
    const from = active;
    setFreshFor(from.id);
    try {
      const fresh = await startFreshChat(workspaceId, from.id);
      rememberSaved([fresh.item]);
      const created: Conversation = {
        id: fresh.conversation.id,
        title: fresh.conversation.title,
        updatedAt: fresh.conversation.updatedAt,
        createdBy: fresh.conversation.createdBy,
        tools: [],
        items: [fresh.item],
        loaded: true,
      };
      setConversations((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
      // The old chat links to the new one (saved with the chat as usual)
      appendItems(from.id, [{ id: crypto.randomUUID(), type: "handover", direction: "out", otherId: created.id, otherTitle: created.title, at: Date.now() }]);
      setActiveId(created.id);
      setTaskSheetOpen(false);
      showChatInAddress(created.id);
      showToast(
        fresh.item.summarised === false
          ? "Fresh chat started. Claude couldn't summarise just now, so it starts from the latest messages instead."
          : `Fresh chat started from a summary${fresh.costCents > 0 ? ` (the summary cost $${(fresh.costCents / 100).toFixed(2)})` : ""}.`,
      );
      requestAnimationFrame(() => textareaRef.current?.focus());
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Couldn't start the fresh chat. Please try again.");
    } finally {
      setFreshFor(null);
    }
  }

  function deleteActive() {
    if (!activeId) return;
    const id = activeId;
    const target = conversations.find((c) => c.id === id);
    if (!window.confirm(`Delete "${target?.title ?? "this conversation"}"? Its messages can't be brought back.`)) return;
    void stop(id);
    setConversations((prev) => prev.filter((c) => c.id !== id));
    setActiveId(null);
    if (target?.isSample) return; // examples only live in this browser
    forgetChat(userId, workspaceId, id);
    deleteConversation(id).catch((error) => {
      console.error(error);
      setSaveError(true);
    });
  }

  function renameActive(title: string) {
    if (!active) return;
    const id = active.id;
    updateConversation(id, (c) => ({ ...c, title }));
    if (active.isSample) return;
    renameConversation(id, title).catch((error) => {
      console.error(error);
      setSaveError(true);
    });
  }

  function toggleTaskPanel() {
    // The live preview takes the task details' place: asking for the details swaps back
    if (window.matchMedia(WIDE_SCREEN_QUERY).matches && liveShown) {
      setLivePanelOpen(false);
      setTaskPanelOpen(true);
    } else if (window.matchMedia(WIDE_SCREEN_QUERY).matches) setTaskPanelOpen((v) => !v);
    else setTaskSheetOpen(true);
  }

  const composer = (size: "normal" | "large") => (
    <>
      {!canWrite ? (
        <p className="rounded-card border border-border bg-surface p-4 text-center text-sm text-muted">
          You have view-only access to this workspace, so you can read conversations but not give Baba tasks.
        </p>
      ) : (
        <Composer
          value={draft}
          onChange={setDraft}
          onSend={send}
          onStop={() => void stop()}
          working={working && !waitingForCard}
          size={size}
          textareaRef={textareaRef}
          addFilesRef={addFilesRef}
          onTalk={() => setTalkOpen(true)}
          hint={estimate ? <EstimateHint estimate={estimate} warning={capWarn} /> : undefined}
          askFirst={
            estimate && capWarn?.level === "likely" && !neverAskBig
              ? { question: `${estimateSentence(estimate)}. Go anyway?`, detail: capWarn.text }
              : estimate?.big && !neverAskBig
                ? { question: `${estimateSentence(estimate)}. Go?`, detail: `This looks like a bigger task (${estimateBasis(estimate)}). It pauses at your spending cap and asks before going over.` }
                : null
          }
          onNeverAsk={() => {
            setNeverAskBig(true);
            try {
              window.localStorage.setItem(NEVER_ASK_KEY, "1");
            } catch {
              // private mode: just for this visit
            }
          }}
          toolbar={
            <ModelPicker
              choice={modelChoice}
              onChange={changeModel}
              defaultLabel={defaultModel}
              started={chatStarted}
              chat={active ? { workspaceId, conversationId: active.id, canWrite } : null}
              onChangeStarted={(choice) => {
                if (!active) return;
                // Picking the model the chat already runs on just cancels a pending change
                setChatPick(active.id, sameChoice(choice, chatModel) ? undefined : choice);
                // Your pick is also your model for new chats, until you change it again
                changeModel(choice);
              }}
            />
          }
        />
      )}
      {saveError && (
        <p role="status" className="mt-2 text-center text-xs text-warning">
          Some changes aren&apos;t saved yet. Baba keeps trying; check your connection.
        </p>
      )}
    </>
  );

  const conversationList = (
    <ConversationList
      conversations={conversations}
      activeId={activeId}
      onSelect={selectConversation}
      onNewChat={startNewChat}
      runningIds={runningIds}
      workspaceId={workspaceId}
    />
  );

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      {/* Conversations column (large screens) */}
      <aside aria-label="Conversations" className="hidden w-72 shrink-0 border-r border-border bg-surface lg:block">
        {conversationList}
      </aside>

      {/* Chat */}
      <section className="flex min-w-0 flex-1 flex-col">
        <ChatHeader
          key={active?.id ?? "new"}
          title={active?.title ?? "New chat"}
          isSample={active?.isSample}
          hasConversation={Boolean(active)}
          canEdit={Boolean(active && (active.isSample || canManage || active.createdBy === userId))}
          taskPanelOpen={taskPanelOpen && !liveShown}
          onOpenConversations={() => setConversationsSheetOpen(true)}
          onToggleTaskPanel={toggleTaskPanel}
          onRename={renameActive}
          onDelete={deleteActive}
          onContinueFresh={canContinueFresh ? () => void continueInFreshChat() : undefined}
          continuingFresh={Boolean(active && freshFor === active.id)}
          onShare={active && !active.isSample && canWrite && (canManage || active.createdBy === userId) && active.items.some((i) => i.type === "user") ? () => setSharing(true) : undefined}
        />
        {active && !active.isSample && <ShareReplayDialog key={`share-${active.id}`} conversationId={active.id} open={sharing} onClose={() => setSharing(false)} />}

        {active ? (
          <>
            <MessageList
              key={active.id}
              workspaceId={workspaceId}
              focusItemId={focus?.itemId}
              focusKey={focus?.n}
              items={shownItems}
              working={working}
              runStartedAt={working ? runStarts.get(active.id) : undefined}
              onUpdateItem={updateItem}
              onToolDecision={decideTool}
              onContinue={continueAfterCap}
              continueChoices={continueChoices}
              cost={active.cost}
              onRetry={retry}
              onCarryOn={carryOn}
              canManage={canManage}
              conversationId={active.id}
              onSend={(text) => void send(text, [])}
              onEdit={(text) => setDraft(text)}
              canWrite={canWrite && !preview}
              teamLive={teamLive.get(active.id)}
            />
            <div className="shrink-0 px-4 pb-3 pt-1 lg:px-8 lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              {hasLive && (
                <div className="mx-auto mb-2 flex max-w-3xl justify-center">
                  <button
                    type="button"
                    onClick={() => (window.matchMedia(LARGE_SCREEN_QUERY).matches ? setLivePanelOpen(true) : setLiveSheetOpen(true))}
                    className={cn(
                      "baba-fade inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-3 py-1.5 text-xs font-medium text-accent transition-colors hover:bg-accent/15",
                      livePanelOpen && "lg:hidden",
                    )}
                  >
                    <Radio aria-hidden="true" className={cn("size-3.5", working && "animate-pulse")} />
                    {working ? "Watch the website being built" : "Open the live preview"}
                  </button>
                </div>
              )}
              <div className="mx-auto max-w-3xl">{composer("normal")}</div>
            </div>
          </>
        ) : (
          <NewChat
            composer={composer("large")}
            onSend={(prompt) => void send(prompt, [])}
            startState={canWrite ? startState : undefined}
            workspaceId={workspaceId}
            templates={
              canWrite
                ? {
                    canManage,
                    onUse: (prompt) => {
                      setDraft(prompt);
                      requestAnimationFrame(() => textareaRef.current?.focus());
                    },
                  }
                : undefined
            }
            onLookLikeThis={
              canWrite
                ? (files) => {
                    addFilesRef.current?.(files);
                    setDraft((current) => (current.trim() ? current : lookLikeThisPrompt(files.length)));
                    requestAnimationFrame(() => {
                      const box = textareaRef.current;
                      if (!box) return;
                      box.focus();
                      box.setSelectionRange(box.value.length, box.value.length);
                    });
                  }
                : undefined
            }
          />
        )}
      </section>

      {/* Live preview column (large screens): the website taking shape while Baba builds it */}
      {liveShown && liveSite && largeScreen && (
        <aside aria-label="Live preview" className="hidden w-[46%] min-w-[380px] max-w-[780px] shrink-0 border-l border-border lg:flex">
          <LivePreview site={liveSite} working={working} onClose={() => setLivePanelOpen(false)} className="w-full" />
        </aside>
      )}

      {/* Task details column (wide screens) */}
      {taskPanelOpen && !liveShown && (
        <aside aria-label="Task details" className="hidden w-80 shrink-0 flex-col border-l border-border bg-surface xl:flex">
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-4">
            <h2 className="text-sm font-semibold text-foreground">Task details</h2>
            <button
              type="button"
              onClick={() => setTaskPanelOpen(false)}
              aria-label="Close task details"
              className="flex size-10 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-raised hover:text-foreground"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>
          <div className="relative min-h-0 flex-1 overflow-y-auto">
            <TaskDetails
              conversation={active}
              onContinueFresh={canContinueFresh ? () => void continueInFreshChat() : undefined}
              continuingFresh={Boolean(active && freshFor === active.id)}
            />
          </div>
        </aside>
      )}

      {toast}
      {talkOpen && canWrite && (
        <TalkMode
          items={active?.items ?? []}
          working={working}
          onSend={(text) => void send(text, [], { voice: true })}
          onStopTask={() => void stop()}
          onClose={() => setTalkOpen(false)}
        />
      )}

      {/* Small-screen sheets */}
      <Sheet open={conversationsSheetOpen} onClose={() => setConversationsSheetOpen(false)} side="left" title="Conversations">
        {conversationList}
      </Sheet>
      {liveSite && (
        <Sheet open={liveSheetOpen && hasLive} onClose={() => setLiveSheetOpen(false)} side="bottom-on-phone" title="Live preview">
          <LivePreview site={liveSite} working={working} titled={false} className="h-[70dvh]" />
        </Sheet>
      )}
      <Sheet open={taskSheetOpen} onClose={() => setTaskSheetOpen(false)} side="bottom-on-phone" title="Task details">
        <TaskDetails
              conversation={active}
              onContinueFresh={canContinueFresh ? () => void continueInFreshChat() : undefined}
              continuingFresh={Boolean(active && freshFor === active.id)}
            />
      </Sheet>
    </div>
  );
}
