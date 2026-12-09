"use client";

import { ImageUp } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { LOOK_ACCEPT, pickLookImages } from "@/lib/chat/look-like-this";
import { cn } from "@/lib/utils";

/**
 * "Make it look like this" on the new-chat screen: pick, drop or paste a screenshot or a photo of a
 * sketch; the picture is attached and a ready-made request is put in the message box to edit and send.
 */
export function LookLikeThis({ onPictures }: { onPictures: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  function take(files: File[]) {
    const { ok, note } = pickLookImages(files);
    setNote(note);
    if (ok.length > 0) onPictures(ok as File[]);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setOver(false);
    take(Array.from(event.dataTransfer.files));
  }

  return (
    <div className="mt-4 w-full max-w-2xl">
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          "group flex w-full items-center gap-3 rounded-card border border-dashed px-4 py-3 text-left transition-colors",
          over ? "border-accent bg-accent/10" : "border-border-strong hover:border-accent/60 hover:bg-surface",
        )}
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent transition-transform group-hover:scale-105">
          <ImageUp aria-hidden="true" className="size-5" />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-foreground">Make it look like this</span>
          <span className="block text-xs text-muted">Drop a screenshot or a photo of a sketch, and Baba builds a web page that matches it.</span>
        </span>
      </button>
      <input
        ref={input}
        type="file"
        accept={LOOK_ACCEPT}
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          take(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {note && (
        <p role="status" className="mt-1.5 text-center text-xs text-danger">
          {note}
        </p>
      )}
    </div>
  );
}
