"use client";

import { Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";

const VIEW = 280; // the crop window, in screen pixels
const OUTPUT = 512; // the saved image, in pixels (square)
const MAX_ZOOM = 4;

type Box = { x: number; y: number; zoom: number };

/**
 * Crop a picture to a square before it's saved: drag to move it, the slider (or + / −, the mouse wheel,
 * or pinch on a trackpad) to zoom, and the arrow keys to nudge. With shape "circle" the window shows a
 * round preview (profile pictures); the saved image is always a square.
 */
export function ImageCropper({
  src,
  shape,
  title,
  onCancel,
  onDone,
}: {
  /** A local address for the chosen picture (URL.createObjectURL), or null when closed. Give it a key, so a new picture starts fresh. */
  src: string | null;
  shape: "circle" | "square";
  title: string;
  onCancel: () => void;
  onDone: (blob: Blob) => void;
}) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [box, setBox] = useState<Box>({ x: 0, y: 0, zoom: 1 });
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ id: number; startX: number; startY: number; x: number; y: number } | null>(null);

  // The smallest size that still fills the window
  const base = size ? VIEW / Math.min(size.w, size.h) : 1;

  /** Keeps the picture covering the whole window (no empty edges). */
  function clamp(next: Box): Box {
    if (!size) return next;
    const zoom = Math.min(MAX_ZOOM, Math.max(1, next.zoom));
    const scale = base * zoom;
    return {
      zoom,
      x: Math.min(0, Math.max(VIEW - size.w * scale, next.x)),
      y: Math.min(0, Math.max(VIEW - size.h * scale, next.y)),
    };
  }

  /** Zooms around the middle of the window, so what's centred stays centred. */
  function zoomTo(zoom: number) {
    setBox((b) => {
      const old = base * b.zoom;
      const next = base * Math.min(MAX_ZOOM, Math.max(1, zoom));
      const cx = (VIEW / 2 - b.x) / old;
      const cy = (VIEW / 2 - b.y) / old;
      return clamp({ zoom, x: VIEW / 2 - cx * next, y: VIEW / 2 - cy * next });
    });
  }

  function onLoad() {
    const img = imgRef.current;
    if (!img) return;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const scale = VIEW / Math.min(w, h);
    setSize({ w, h });
    // Start centred
    setBox({ zoom: 1, x: (VIEW - w * scale) / 2, y: (VIEW - h * scale) / 2 });
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: box.x, y: box.y };
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    setBox((b) => clamp({ ...b, x: d.x + event.clientX - d.startX, y: d.y + event.clientY - d.startY }));
  }
  function onPointerUp() {
    drag.current = null;
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 40 : 10;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[event.key]) {
      event.preventDefault();
      const [dx, dy] = moves[event.key];
      setBox((b) => clamp({ ...b, x: b.x + dx, y: b.y + dy }));
    } else if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomTo(box.zoom + 0.2);
    } else if (event.key === "-") {
      event.preventDefault();
      zoomTo(box.zoom - 0.2);
    }
  }

  // The mouse wheel zooms (a passive React listener can't stop the page scrolling, so it's added here)
  const windowRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoomTo);
  useEffect(() => {
    zoomRef.current = zoomTo;
  });
  const boxZoom = useRef(box.zoom);
  useEffect(() => {
    boxZoom.current = box.zoom;
  }, [box.zoom]);
  useEffect(() => {
    const el = windowRef.current;
    if (!el) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      zoomRef.current(boxZoom.current * Math.exp(-event.deltaY / 400));
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [src, size]);

  async function save() {
    const img = imgRef.current;
    if (!img || !size) return;
    setSaving(true);
    const scale = base * box.zoom;
    const canvas = document.createElement("canvas");
    canvas.width = OUTPUT;
    canvas.height = OUTPUT;
    const context = canvas.getContext("2d");
    if (!context) return setFailed(true);
    context.imageSmoothingQuality = "high";
    const side = VIEW / scale;
    context.drawImage(img, -box.x / scale, -box.y / scale, side, side, 0, 0, OUTPUT, OUTPUT);
    // WebP where the browser can make it (smaller), otherwise PNG (keeps transparent logos)
    const blob =
      (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9)).then((b) => (b?.type === "image/webp" ? b : null))) ??
      (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png")));
    if (!blob) {
      setSaving(false);
      return setFailed(true);
    }
    onDone(blob);
  }

  const scale = base * box.zoom;
  return (
    <Sheet
      open={Boolean(src)}
      onClose={onCancel}
      side="center"
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving} loadingText="Saving…" disabled={!size}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-4 p-4">
        <p className="text-center text-sm text-muted">Drag to move the picture. Use the slider to zoom.</p>
        <div
          ref={windowRef}
          role="application"
          aria-label="Crop area. Arrow keys move the picture, plus and minus zoom."
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown}
          className="relative shrink-0 cursor-grab touch-none select-none overflow-hidden rounded-lg bg-surface-raised focus:outline-none focus-visible:ring-2 focus-visible:ring-accent active:cursor-grabbing"
          style={{ width: VIEW, height: VIEW }}
        >
          {src && (
            // eslint-disable-next-line @next/next/no-img-element -- a local preview of the chosen file
            <img
              ref={imgRef}
              src={src}
              alt=""
              draggable={false}
              onLoad={onLoad}
              onError={() => setFailed(true)}
              className="pointer-events-none absolute left-0 top-0 max-w-none origin-top-left"
              style={size ? { width: size.w * scale, height: size.h * scale, transform: `translate(${box.x}px, ${box.y}px)` } : { opacity: 0 }}
            />
          )}
          {/* Shades what will be cut off */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 ${shape === "circle" ? "rounded-full" : "rounded-md"}`}
            style={{ boxShadow: "0 0 0 9999px rgb(0 0 0 / 0.55)", outline: "2px solid rgb(255 255 255 / 0.85)" }}
          />
        </div>
        <div className="flex w-full max-w-[280px] items-center gap-2">
          <button
            type="button"
            onClick={() => zoomTo(box.zoom - 0.25)}
            aria-label="Zoom out"
            className="flex size-10 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-foreground"
          >
            <Minus aria-hidden="true" className="size-4" />
          </button>
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={box.zoom}
            onChange={(e) => zoomTo(Number(e.target.value))}
            aria-label="Zoom"
            className="min-w-0 flex-1 accent-[var(--color-accent)]"
          />
          <button
            type="button"
            onClick={() => zoomTo(box.zoom + 0.25)}
            aria-label="Zoom in"
            className="flex size-10 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-foreground"
          >
            <Plus aria-hidden="true" className="size-4" />
          </button>
        </div>
        {failed && (
          <p role="alert" className="text-sm text-danger">
            Couldn&apos;t open that picture. Try a different PNG, JPG or WebP file.
          </p>
        )}
      </div>
    </Sheet>
  );
}
