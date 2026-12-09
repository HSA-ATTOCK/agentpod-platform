"use client";

import { Check, Maximize2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { fileDownloadUrl } from "@/lib/baba/client";
import { pickMessage, type ChoiceOption } from "@/lib/chat/choices";
import { buildSrcdoc } from "@/lib/live-preview";
import { cn } from "@/lib/utils";
import type { ChatItem } from "@/types/chat";

type ChoicesItem = Extract<ChatItem, { type: "choices" }>;

// svg and html versions are fetched once and shared by the small and the large view
const texts = new Map<string, Promise<string>>();
function loadText(url: string) {
  let pending = texts.get(url);
  if (!pending) {
    pending = fetch(url, { credentials: "same-origin" }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))));
    pending.catch(() => texts.delete(url));
    texts.set(url, pending);
  }
  return pending;
}

function useFileText(url: string | null) {
  const [state, setState] = useState<{ url: string | null; text?: string; failed?: boolean }>({ url: null });
  useEffect(() => {
    if (!url) return;
    let live = true;
    loadText(url).then(
      (text) => live && setState({ url, text }),
      () => live && setState({ url, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [url]);
  return state.url === url ? state : { url };
}

const PAGE_WIDTH = 1280;

/** A web page drawn at desktop width and shrunk to fit its box (small view), or at full size. */
function PageFrame({ html, name, title, fit }: { html: string; name: string; title: string; fit: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = box.current;
    if (!element || !fit) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit]);
  const srcdoc = buildSrcdoc({ [name]: html }, name);
  if (!fit) {
    return <iframe title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={srcdoc} className="size-full bg-white" />;
  }
  const scale = size.width ? size.width / PAGE_WIDTH : 0;
  return (
    <div ref={box} className="relative size-full overflow-hidden bg-white">
      {scale > 0 && (
        <iframe
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={srcdoc}
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
          style={{ width: PAGE_WIDTH, height: size.height / scale, transform: `scale(${scale})` }}
        />
      )}
    </div>
  );
}

/** One version's picture, drawing or page. */
function ChoicePreview({ option, conversationId, large }: { option: ChoiceOption; conversationId: string; large?: boolean }) {
  const file = option.file;
  const textUrl = file && file.kind !== "image" ? `${fileDownloadUrl(file.id, conversationId)}&text=1` : null;
  const loaded = useFileText(textUrl);
  const [broken, setBroken] = useState(false);

  if (!file) {
    return (
      <div className={cn("flex size-full items-center justify-center bg-surface p-4 text-center", large ? "text-2xl" : "text-base")}>
        <p className="font-medium text-foreground">{option.text ?? option.title}</p>
      </div>
    );
  }
  if (file.kind === "image") {
    return broken ? (
      <Unavailable />
    ) : (
      // eslint-disable-next-line @next/next/no-img-element -- a file from the chat, served by our own route
      <img
        src={`${fileDownloadUrl(file.id, conversationId)}&inline=1`}
        alt={option.title}
        onError={() => setBroken(true)}
        className="size-full bg-white object-contain"
      />
    );
  }
  if (loaded.failed) return <Unavailable />;
  if (loaded.text === undefined) {
    return (
      <div className="flex size-full items-center justify-center bg-surface">
        <Spinner />
      </div>
    );
  }
  if (file.kind === "svg") {
    // As a picture, an svg can't run anything
    return (
      // eslint-disable-next-line @next/next/no-img-element -- an svg drawing shown as a picture
      <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(loaded.text)}`} alt={option.title} className="size-full bg-white object-contain p-3" />
    );
  }
  return <PageFrame html={loaded.text} name={file.name} title={`Version: ${option.title}`} fit={!large} />;
}

function Unavailable() {
  return <div className="flex size-full items-center justify-center bg-surface p-3 text-center text-xs text-muted">This version can&apos;t be shown. Ask Baba to make it again.</div>;
}

/**
 * Baba's versions side by side (a row you swipe on phones). Tapping "Use this one" tells Baba
 * which one to carry on with; "View larger" opens a version full screen.
 */
export function ChoicesCard({
  item,
  conversationId,
  onUpdate,
  onSend,
  busy,
  canPick,
}: {
  item: ChoicesItem;
  conversationId: string;
  onUpdate: (patch: Partial<ChatItem>) => void;
  onSend: (text: string) => void;
  busy: boolean;
  canPick: boolean;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const chosen = item.chosen;
  const decided = chosen !== undefined;
  const count = item.options.length;
  const pages = item.options.some((o) => o.file?.kind === "html");

  function pick(index: number) {
    if (decided || busy || !canPick) return;
    onUpdate({ chosen: index } as Partial<ChatItem>);
    onSend(pickMessage(index, item.options[index]));
    setOpen(null);
  }

  const viewing = open === null ? null : item.options[open];

  return (
    <section aria-label={item.question} className="rounded-card border border-border bg-surface-raised p-3 sm:p-4">
      <p className="text-sm font-semibold text-foreground">{item.question}</p>
      <p className="mt-0.5 text-xs text-muted">
        {decided ? `You picked ${item.options[chosen]?.title ?? `option ${chosen + 1}`}.` : busy ? "You can pick one as soon as Baba finishes." : "Tap the one you like. Baba carries on with it."}
      </p>
      <ul
        className={cn(
          "-mx-3 mt-3 flex snap-x snap-mandatory gap-3 overflow-x-auto px-3 pb-1 sm:mx-0 sm:grid sm:overflow-visible sm:px-0",
          count === 2 ? "sm:grid-cols-2" : count === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2 xl:grid-cols-4",
        )}
      >
        {item.options.map((option, index) => {
          const isChosen = chosen === index;
          return (
            <li
              key={index}
              className={cn(
                "flex w-[78%] shrink-0 snap-start flex-col overflow-hidden rounded-xl border bg-background transition sm:w-auto",
                isChosen ? "border-accent ring-2 ring-accent/60" : "border-border",
                decided && !isChosen && "opacity-55",
              )}
            >
              <button
                type="button"
                onClick={() => setOpen(index)}
                className={cn("group relative block w-full overflow-hidden border-b border-border text-left", pages ? "aspect-[4/3]" : "aspect-square")}
                aria-label={`View ${option.title} larger`}
              >
                <ChoicePreview option={option} conversationId={conversationId} />
                <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-[11px] font-medium text-white opacity-90 transition group-hover:opacity-100">
                  <Maximize2 aria-hidden="true" className="size-3" /> View larger
                </span>
                {isChosen && (
                  <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-1 text-[11px] font-semibold text-accent-foreground">
                    <Check aria-hidden="true" className="size-3" /> Picked
                  </span>
                )}
              </button>
              <div className="flex flex-1 flex-col gap-2 p-3">
                <div className="flex-1">
                  <p className="text-sm font-semibold text-foreground">
                    <span className="text-muted">{index + 1}.</span> {option.title}
                  </p>
                  {option.description && <p className="mt-0.5 text-xs text-muted">{option.description}</p>}
                  {option.file && option.text && <p className="mt-1 text-xs text-foreground">{option.text}</p>}
                </div>
                {!decided && canPick && (
                  <Button size="sm" variant={index === 0 ? "primary" : "secondary"} disabled={busy} onClick={() => pick(index)}>
                    Use this one
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {count > 1 && <p className="mt-2 text-center text-[11px] text-subtle sm:hidden">Swipe to see all {count}</p>}

      <Sheet
        open={viewing !== null}
        onClose={() => setOpen(null)}
        side="full"
        title={viewing ? `${(open ?? 0) + 1}. ${viewing.title}` : ""}
        footer={
          viewing && !decided && canPick ? (
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setOpen(null)}>
                Back
              </Button>
              <Button disabled={busy} onClick={() => pick(open ?? 0)}>
                Use this one
              </Button>
            </div>
          ) : undefined
        }
      >
        {viewing && (
          <div className="flex h-full min-h-[60dvh] flex-col gap-2 p-3 sm:p-4">
            {viewing.description && <p className="text-sm text-muted">{viewing.description}</p>}
            <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border">
              <ChoicePreview option={viewing} conversationId={conversationId} large />
            </div>
          </div>
        )}
      </Sheet>
    </section>
  );
}
