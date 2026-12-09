"use client";

import { ArrowUp, CircleAlert, FileText, Loader2, Paperclip, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { uploadForBaba } from "@/lib/baba/client";
import { clipboardFiles } from "@/lib/chat/paste";
import { cn } from "@/lib/utils";
import type { ChatAttachment } from "@/types/chat";
import { TalkButton } from "./talk-button";
import { VoiceInput } from "./voice-input";

const MAX_LINES = 8;
const LINE_HEIGHT_PX = 20;

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type ComposerProps = {
  value: string;
  onChange: (value: string) => void;
  onSend: (text: string, attachments: ChatAttachment[]) => void;
  onStop: () => void;
  working: boolean;
  /** Bigger box for the new-chat screen. */
  size?: "normal" | "large";
  /** Lets the parent focus the text box (e.g. after picking a suggestion). */
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  /** Lets the parent attach files (e.g. ones shared into Baba from another app). */
  addFilesRef?: RefObject<((files: File[]) => void) | null>;
  /** Shown under the text box, inside the message box (the model picker). */
  toolbar?: ReactNode;
  /** Opens talk mode (a spoken conversation). Without it there's no Talk button. */
  onTalk?: () => void;
  /** A line under the box (the time and cost estimate). */
  hint?: ReactNode;
  /** Ask before sending (a big task): "About 25 minutes, about $6.50. Go?" Nothing is lost on "Not now". */
  askFirst?: { question: string; detail: string } | null;
  /** "Don't ask me again" was ticked. */
  onNeverAsk?: () => void;
};

// Most files Baba can take in one message
const MAX_FILES = 5;

/** Typing somewhere else (another box on the page): a paste there isn't for Baba. */
const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/** The message box: grows with text, attaches files, sends with Enter. */
export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  working,
  size = "normal",
  textareaRef,
  addFilesRef,
  toolbar,
  onTalk,
  hint,
  askFirst,
  onNeverAsk,
}: ComposerProps) {
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  // Small pictures of attached images (kept here only: they never leave the browser)
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // "Go?" before a big task, and whether "Don't ask me again" is ticked
  const [confirming, setConfirming] = useState(false);
  const [neverAsk, setNeverAsk] = useState(false);
  const fallbackRef = useRef<HTMLTextAreaElement | null>(null);
  const inputRef = textareaRef ?? fallbackRef;

  const uploading = attachments.some((a) => a.status === "uploading");
  const ready = attachments.filter((a) => a.status === "ready");
  const canSend = !uploading && (value.trim().length > 0 || ready.length > 0);

  // Grow the textarea with its content, up to MAX_LINES
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_LINES * LINE_HEIGHT_PX + 16)}px`;
  }, [value, inputRef]);

  function send() {
    if (!canSend || working) return;
    if (askFirst && !confirming) {
      setConfirming(true);
      return;
    }
    if (confirming && neverAsk) onNeverAsk?.();
    setConfirming(false);
    onSend(value.trim(), ready);
    setAttachments([]);
    clearPreviews();
  }

  function clearPreviews(ids?: string[]) {
    setPreviews((prev) => {
      const next = { ...prev };
      for (const id of ids ?? Object.keys(prev)) {
        if (next[id]) URL.revokeObjectURL(next[id]);
        delete next[id];
      }
      return next;
    });
  }

  function removeAttachment(id: string) {
    setAttachments((prev) => prev.filter((f) => f.id !== id));
    clearPreviews([id]);
  }

  // Free the pictures when the message box goes away
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  useEffect(() => () => Object.values(previewsRef.current).forEach((url) => URL.revokeObjectURL(url)), []);

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = clipboardFiles(event.clipboardData);
    if (files.length === 0) return; // ordinary text: pasted as usual
    event.preventDefault();
    handleFiles(files);
  }

  // A screenshot pasted while nothing is being typed in (e.g. after clicking in the chat) still
  // lands in the message box
  useEffect(() => {
    function onPaste(event: globalThis.ClipboardEvent) {
      if (event.defaultPrevented || isEditable(event.target) || !inputRef.current?.isConnected) return;
      const files = clipboardFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      handleFilesRef.current(files);
      inputRef.current.focus();
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [inputRef]);

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragging(false);
    handleFiles(event.dataTransfer.files);
    inputRef.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  }

  const handleFilesRef = useRef(handleFiles);
  useEffect(() => {
    handleFilesRef.current = handleFiles;
  });

  useEffect(() => {
    if (!addFilesRef) return;
    addFilesRef.current = handleFiles;
    return () => {
      if (addFilesRef.current === handleFiles) addFilesRef.current = null;
    };
  });

  function handleFiles(files: FileList | File[] | null) {
    if (!files) return;
    const room = MAX_FILES - attachments.length;
    const all = Array.from(files);
    const picked = all.slice(0, Math.max(0, room));
    setNote(all.length > picked.length ? `Up to ${MAX_FILES} files per message: ${all.length - picked.length} not added.` : null);
    const added: ChatAttachment[] = picked.map((file) => ({
      id: crypto.randomUUID(),
      name: file.name,
      sizeLabel: formatSize(file.size),
      status: "uploading",
    }));
    setAttachments((prev) => [...prev, ...added]);
    const pictures = Object.fromEntries(
      picked.flatMap((file, i) => (file.type.startsWith("image/") ? [[added[i].id, URL.createObjectURL(file)]] : [])),
    );
    if (Object.keys(pictures).length > 0) setPreviews((prev) => ({ ...prev, ...pictures }));

    // Upload straight away, so sending is instant
    picked.forEach((file, i) => {
      const id = added[i].id;
      uploadForBaba(file)
        .then((up) =>
          setAttachments((prev) =>
            prev.map((a) =>
              a.id === id ? { ...a, status: "ready", upload: { fileId: up.fileId, token: up.token, mimeType: up.mimeType } } : a,
            ),
          ),
        )
        .catch((error: unknown) =>
          setAttachments((prev) =>
            prev.map((a) =>
              a.id === id ? { ...a, status: "failed", error: error instanceof Error ? error.message : "Upload failed." } : a,
            ),
          ),
        );
    });
  }

  return (
    <div className="w-full">
      {confirming && askFirst && (
        <div role="group" aria-label="Check before starting" className="baba-fade mb-2 rounded-card border border-accent/40 bg-accent/10 p-3">
          <p className="text-sm font-semibold text-foreground">{askFirst.question}</p>
          <p className="mt-0.5 text-xs text-muted">{askFirst.detail}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button type="button" autoFocus onClick={send} className="h-9 rounded-full bg-accent px-4 text-sm font-semibold text-accent-foreground transition-colors hover:bg-accent-hover">
              Go
            </button>
            <button type="button" onClick={() => setConfirming(false)} className="h-9 rounded-full px-3 text-sm font-medium text-muted transition-colors hover:bg-surface-hover hover:text-foreground">
              Not now
            </button>
            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" checked={neverAsk} onChange={(e) => setNeverAsk(e.target.checked)} className="size-3.5 accent-[var(--accent)]" />
              Don&apos;t ask me again
            </label>
          </div>
        </div>
      )}
      <div
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={handleDrop}
        className={cn(
          "rounded-card border border-border bg-surface-raised shadow-lg transition-colors focus-within:border-accent/70",
          dragging && "border-accent bg-accent/5",
          size === "large" ? "p-4" : "p-2.5",
        )}
      >
        {attachments.length > 0 && (
          <ul className="mb-2 flex flex-wrap gap-1.5 px-1 pt-1" aria-label="Files to send">
            {attachments.map((file) => (
              <li
                key={file.id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface py-1 pl-2.5 pr-1 text-xs text-foreground"
              >
                {previews[file.id] ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a local picture of the file, not a page image
                  <img src={previews[file.id]} alt="" className={cn("-my-0.5 size-7 rounded object-cover", file.status === "uploading" && "opacity-50")} />
                ) : null}
                {file.status === "uploading" ? (
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin text-subtle" />
                ) : file.status === "failed" ? (
                  <CircleAlert aria-hidden="true" className="size-3.5 text-danger" />
                ) : previews[file.id] ? null : (
                  <FileText aria-hidden="true" className="size-3.5 text-accent" />
                )}
                <span className={cn("max-w-40 truncate", file.status === "failed" && "text-danger")} title={file.error ?? file.name}>
                  {file.name}
                </span>
                <span className={file.status === "failed" ? "text-danger" : "text-subtle"}>
                  {file.status === "uploading" ? "Uploading…" : file.status === "failed" ? (file.error ?? "Failed") : file.sizeLabel}
                </span>
                <button
                  type="button"
                  onClick={() => removeAttachment(file.id)}
                  aria-label={`Remove ${file.name}`}
                  className="-my-2 -mr-2 flex size-10 items-center justify-center rounded text-subtle hover:text-danger"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.txt,.md,.json,.png,.jpg,.jpeg,.webp,.gif,.mp3,.wav,.m4a,.ogg,.weba,.aac,.flac"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              handleFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Attach files"
            title="Attach files (or paste a screenshot with Ctrl+V / ⌘V, or drop files here)"
            className="flex size-10 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
          >
            <Paperclip aria-hidden="true" className="size-5" />
          </button>

          <label htmlFor="composer-input" className="sr-only">
            Message Baba
          </label>
          <textarea
            id="composer-input"
            ref={inputRef}
            rows={1}
            value={value}
            onChange={(e) => {
              setConfirming(false);
              onChange(e.target.value);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder="Ask Baba to do anything…"
            className={cn(
              "min-w-0 flex-1 resize-none bg-transparent py-2 leading-5 text-foreground placeholder:truncate placeholder:text-subtle focus:outline-none focus-visible:outline-none",
              size === "large" ? "text-base" : "text-sm",
            )}
          />

          <VoiceInput value={value} onChange={onChange} />

          {working ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop"
              className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface text-foreground transition-colors hover:bg-surface-hover"
            >
              <Square aria-hidden="true" className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={send}
              disabled={!canSend}
              aria-label="Send message"
              className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowUp aria-hidden="true" className="size-5" />
            </button>
          )}
        </div>
        {(toolbar || onTalk) && (
          <div className="mt-1 flex min-w-0 items-center gap-2">
            <div className="min-w-0">{toolbar}</div>
            {onTalk && !working && <TalkButton onTalk={onTalk} />}
          </div>
        )}
      </div>
      {dragging && <p className="sr-only" aria-live="polite">Drop to attach</p>}
      {note && (
        <p role="status" className="mt-2 text-center text-xs text-danger">
          {note}
        </p>
      )}
      {hint && !working && <div className="mt-2 flex justify-center">{hint}</div>}
      <p className="mt-2 text-center text-[11px] text-subtle">
        Baba can make mistakes. Sensitive actions always need your approval.
      </p>
    </div>
  );
}
