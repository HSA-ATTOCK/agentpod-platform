/**
 * Browser-side helpers for talking to our /api/baba routes.
 * (The Anthropic API key stays on the server; the browser never sees it.)
 */
import type { ChatModelChoice, ModelPicks } from "./chat-models";
import type { BabaChatRequest, BabaStreamEvent } from "./protocol";
import type { ChatItem } from "@/types/chat";

async function readError(response: Response) {
  try {
    const data = (await response.json()) as { error?: string };
    return data.error ?? `Request failed (${response.status}).`;
  } catch {
    return `Request failed (${response.status}).`;
  }
}

/** Our server answered with an error (as opposed to the connection dropping). */
export class BabaRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * True for a connection that dropped: the phone locked, the app went to the background, Wi-Fi
 * changed, a proxy closed a long request ("Load failed" on iPhone, "Failed to fetch" in Chrome).
 * Baba keeps working on the server meanwhile; the chat just reconnects.
 */
export function isConnectionError(error: unknown) {
  if (error instanceof BabaRequestError) return error.status >= 500 || error.status === 408 || error.status === 429;
  return error instanceof TypeError || (error instanceof Error && /load failed|failed to fetch|network|fetch|protocol|connection|terminated|aborted|socket|timed? ?out/i.test(error.message));
}

/** Messages older versions of the chat saved when the connection dropped: not worth showing. */
export function isConnectionNoise(text: string) {
  return /^(load failed|failed to fetch|networkerror when attempting to fetch resource\.?|the network connection was lost\.?|network error|lost the connection to baba\b.*)$/i.test(text.trim());
}

export type StreamOptions = { signal: AbortSignal; onEvent: (event: BabaStreamEvent) => void };

/** Sends a message to Baba and calls onEvent for every progress event until the turn ends. */
export function streamBaba(request: BabaChatRequest, options: StreamOptions) {
  return postAndStream("/api/baba/chat", request, options);
}

/** "Continue" after the spending cap: raises the cap and streams the rest of the same task. */
export function resumeBaba(conversationId: string, options: StreamOptions, addCents?: number) {
  return postAndStream("/api/baba/resume", { conversationId, ...(addCents ? { addCents } : {}) }, options);
}

/** Reconnects to a running task after the connection dropped (replays what was missed). */
export function watchBaba(conversationId: string, options: StreamOptions) {
  return postAndStream("/api/baba/watch", { conversationId }, options);
}

async function postAndStream(url: string, payload: unknown, { signal, onEvent }: StreamOptions) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  if (!response.ok || !response.body) throw new BabaRequestError(await readError(response), response.status);

  // Newline-delimited JSON: one event per line
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) onEvent(JSON.parse(line) as BabaStreamEvent);
    }
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer) as BabaStreamEvent);
}

/** Uploads a file for Baba to work on. */
export async function uploadForBaba(file: File) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch("/api/baba/uploads", { method: "POST", body: form });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as { fileId: string; token: string; name: string; mimeType: string; sizeBytes: number };
}

/** Stop button: asks Baba to stop working on the current task. */
export async function interruptBaba(conversationId: string) {
  const response = await fetch("/api/baba/interrupt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId }),
  });
  if (!response.ok) throw new Error(await readError(response));
}

/** Approve or deny a tool call Baba paused on. */
/**
 * Sends a person's answer to an approval card. `decided` is set when it had already been answered
 * (in another tab, on a notification, or a repeated card): how it was decided then.
 */
export async function confirmBabaTool(
  conversationId: string,
  toolUseId: string,
  allow: boolean,
  /** "Approve, and allow this for…" (owners and admins): how long Baba may do it without asking. */
  trust?: "hour" | "day" | "always",
): Promise<{ decided?: "approved" | "rejected"; trustedUntil?: string | null; trustError?: string; undo?: { id: string; label: string } }> {
  const response = await fetch("/api/baba/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversationId, toolUseId, allow, ...(trust ? { trust } : {}) }),
  });
  if (response.status === 409) {
    const body = (await response.clone().json().catch(() => ({}))) as { decided?: unknown };
    if (body.decided === "approved" || body.decided === "rejected") {
      void clearChatNotifications(conversationId);
      return { decided: body.decided };
    }
  }
  if (!response.ok) throw new Error(await readError(response));
  void clearChatNotifications(conversationId);
  const body = (await response.json().catch(() => ({}))) as { trustedUntil?: string | null; trustError?: string; undo?: { id?: unknown; label?: unknown } };
  const undo = typeof body.undo?.id === "string" && typeof body.undo.label === "string" ? { id: body.undo.id, label: body.undo.label } : undefined;
  return { ...(trust ? { trustedUntil: body.trustedUntil, trustError: body.trustError } : {}), ...(undo ? { undo } : {}) };
}

export type UndoListItem = { id: string; label: string; toolName: string; toolUseId: string; conversationId: string | null; createdAt: string; status: "available" | "running" | "done" | "failed"; error: string | null; canUndo: boolean };

/** What can be undone (last 7 days), for one chat or the whole workspace. Empty when it can't be loaded. */
export async function fetchUndos(conversationId?: string): Promise<UndoListItem[]> {
  try {
    const response = await fetch(`/api/baba/undo${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ""}`, { cache: "no-store" });
    if (!response.ok) return [];
    const body = (await response.json().catch(() => ({}))) as { undos?: UndoListItem[] };
    return Array.isArray(body.undos) ? body.undos : [];
  } catch {
    return [];
  }
}

/** Undo an approved action (its reverse step runs now). Returns what happened, in plain words; throws if it didn't work. */
export async function undoBabaAction(undoId: string): Promise<string> {
  const response = await fetch("/api/baba/undo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: undoId }),
  });
  if (!response.ok) throw new Error(await readError(response));
  const body = (await response.json().catch(() => ({}))) as { message?: unknown };
  return typeof body.message === "string" ? body.message : "Undone.";
}

/** The models picked in Ask Baba, from the server (null when it couldn't be reached). */
export async function fetchModelPicks(workspaceId: string): Promise<ModelPicks | null> {
  try {
    const response = await fetch(`/api/baba/model-picks?workspaceId=${encodeURIComponent(workspaceId)}`, { cache: "no-store" });
    if (!response.ok) return null;
    return (await response.json()) as ModelPicks;
  } catch {
    return null;
  }
}

/**
 * Saves a pick on the server: for a chat (from its next message) when conversationId is given,
 * otherwise for new chats. pick undefined removes it. Throws if it couldn't be saved.
 */
export async function saveModelPick(workspaceId: string, input: { conversationId?: string; pick: ChatModelChoice | null | undefined }) {
  const response = await fetch("/api/baba/model-picks", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId, conversationId: input.conversationId, pick: input.pick ?? null, clear: input.pick === undefined }),
  });
  if (!response.ok) throw new Error(await readError(response));
}

export type FreshChat = {
  conversation: { id: string; title: string; updatedAt: string; createdBy: string };
  item: Extract<ChatItem, { type: "handover" }>;
  /** What the summary cost, in cents (0 when the latest messages were carried instead). */
  costCents: number;
};

/** "Continue in a fresh chat": summarises the chat and starts a new chat from the summary. */
export async function startFreshChat(workspaceId: string, conversationId: string): Promise<FreshChat> {
  const response = await fetch("/api/baba/fresh-chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId, conversationId }),
  });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as FreshChat;
}

/** Answered in the app: remove that chat's notification from the phone / computer (and the icon count). */
async function clearChatNotifications(conversationId: string) {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const registration = await navigator.serviceWorker.getRegistration();
    const open = (await registration?.getNotifications({ tag: `chat-${conversationId}` })) ?? [];
    open.forEach((n) => n.close());
  } catch {
    // Nothing to tidy up in this browser
  }
}

export function fileDownloadUrl(fileId: string, conversationId: string) {
  return `/api/baba/files/${encodeURIComponent(fileId)}?conversation=${encodeURIComponent(conversationId)}`;
}

/**
 * Pictures shown right in the chat (e.g. a website screenshot). SVG is left out on purpose:
 * it can contain scripts, so it's only ever downloaded.
 */
export const INLINE_IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/** Guesses the file kind from its extension, for the icon. */
export function fileKindFromName(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["xlsx", "xls", "csv"].includes(ext)) return "spreadsheet" as const;
  if (["docx", "doc", "pdf", "md", "txt"].includes(ext)) return "document" as const;
  if (["pptx", "ppt"].includes(ext)) return "presentation" as const;
  if (INLINE_IMAGE_TYPES[ext]) return "image" as const;
  return "other" as const;
}

/** The kind saved in the files table (Projects page). Its database rule has no "image": pictures are saved as "other". */
export function storedFileKind(name: string) {
  const kind = fileKindFromName(name);
  return kind === "image" ? ("other" as const) : kind;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
