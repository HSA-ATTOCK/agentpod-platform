"use client";

import { Monitor, Smartphone, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildSrcdoc, pagesOf, resolveRef, type LiveSite } from "@/lib/live-preview";
import { cn } from "@/lib/utils";

const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/**
 * The website taking shape while Baba builds it: the pages it has written so far, shown in a
 * locked-down frame (its own scripts run, but it can't reach Baba, your account or the internet's
 * APIs). It follows the page Baba is working on, sweeps on each update and lights up what changed.
 */
export function LivePreview({
  site,
  working,
  onClose,
  className,
  titled = true,
}: {
  site: LiveSite;
  working: boolean;
  onClose?: () => void;
  className?: string;
  /** Show "Live preview" (off where the sheet around it already says so). */
  titled?: boolean;
}) {
  const pages = pagesOf(site.files);
  const [picked, setPicked] = useState<string | null>(null);
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  const scrolls = useRef(new Map<string, number>());
  const frame = useRef<HTMLIFrameElement>(null);

  // Follow Baba: the page it changed last (or the page a changed stylesheet belongs to stays put)
  const lastPage = site.last && /\.html?$/i.test(site.last.path) ? site.last.path : null;
  const [following, setFollowing] = useState(true);
  const page = (following ? (lastPage ?? picked) : picked) ?? pages[0] ?? null;
  const highlight = site.last && (site.last.path === page || !/\.html?$/i.test(site.last.path)) ? site.last.highlight : "";

  // Re-rendering on every small edit would flicker: at most about three times a second. The
  // scroll position is kept per page, unless there's a change to show.
  const [shown, setShown] = useState({ files: site.files, page, highlight, version: site.version, scrollY: 0 });
  const lastRender = useRef(0);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        lastRender.current = Date.now();
        setShown({ files: site.files, page, highlight, version: site.version, scrollY: highlight || !page ? 0 : (scrolls.current.get(page) ?? 0) });
      },
      Math.max(0, lastRender.current + 350 - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [site.files, site.version, page, highlight]);
  const srcdoc = useMemo(
    () => (shown.page ? buildSrcdoc(shown.files, shown.page, { highlight: shown.highlight, scrollY: shown.scrollY }) : ""),
    [shown],
  );

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data as { babaLive?: boolean; type?: string; y?: number; from?: string; href?: string };
      if (!data?.babaLive) return;
      if (data.type === "scroll" && shown.page && typeof data.y === "number") scrolls.current.set(shown.page, data.y);
      if (data.type === "navigate" && typeof data.from === "string" && typeof data.href === "string") {
        const target = resolveRef(data.from, data.href);
        if (target && site.files[target] !== undefined && /\.html?$/i.test(target)) {
          setPicked(target);
          setFollowing(false);
        }
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [shown.page, site.files]);

  const changed = site.last ? baseName(site.last.path) : null;

  return (
    <div className={cn("flex min-h-0 flex-col bg-surface", className)} data-live-preview>
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <span className={titled ? undefined : "sr-only"}>Live preview</span>
          {working ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-danger/15 px-2 py-0.5 text-[10px] font-bold tracking-wider text-danger">
              <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-danger" />
              LIVE
            </span>
          ) : (
            <span className="rounded-full bg-surface-raised px-2 py-0.5 text-[10px] font-medium text-muted">Latest</span>
          )}
        </h2>
        {changed && (
          <span key={site.version} role="status" aria-live="polite" className="baba-fade min-w-0 truncate text-xs text-muted">
            {working ? "Updating " : "Last change: "}
            <span className={cn("font-medium text-foreground", working && "baba-shimmer")}>{changed}</span>
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <div role="group" aria-label="Screen size" className="flex rounded-lg border border-border p-0.5">
            {(["desktop", "phone"] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDevice(d)}
                aria-pressed={device === d}
                aria-label={d === "desktop" ? "Computer size" : "Phone size"}
                className={cn("flex size-7 items-center justify-center rounded-md transition-colors", device === d ? "bg-accent/15 text-accent" : "text-subtle hover:text-foreground")}
              >
                {d === "desktop" ? <Monitor aria-hidden="true" className="size-3.5" /> : <Smartphone aria-hidden="true" className="size-3.5" />}
              </button>
            ))}
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close live preview"
              className="flex size-10 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-raised hover:text-foreground"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          )}
        </div>
      </div>

      {pages.length > 1 && (
        <nav aria-label="Pages" className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-3 py-2">
          {pages.map((p) => (
            <button
              key={p}
              type="button"
              aria-current={p === page ? "page" : undefined}
              onClick={() => {
                setPicked(p);
                setFollowing(false);
              }}
              className={cn(
                "shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                p === page ? "bg-surface-raised text-foreground" : "text-muted hover:text-foreground",
                p === lastPage && working && "text-accent",
              )}
            >
              {baseName(p)}
            </button>
          ))}
          {!following && (
            <button type="button" onClick={() => setFollowing(true)} className="ml-auto shrink-0 rounded-md px-2.5 py-1 text-xs font-medium text-accent hover:underline">
              Follow Baba
            </button>
          )}
        </nav>
      )}

      <div className="relative min-h-0 flex-1 overflow-hidden bg-background p-2">
        {page ? (
          <div className={cn("relative mx-auto h-full overflow-hidden rounded-lg border border-border bg-white", device === "phone" ? "w-[390px] max-w-full rounded-[1.75rem] border-4 border-border-strong" : "w-full")}>
            <iframe
              ref={frame}
              title={`Live preview of ${baseName(page)}`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={srcdoc}
              className="size-full bg-white"
            />
            {/* A band of light sweeps down the page on every update */}
            <div key={shown.version} aria-hidden="true" className="baba-sweep pointer-events-none absolute inset-x-0 top-0 h-24" />
          </div>
        ) : (
          <p className="p-6 text-center text-sm text-muted">The first page appears here as soon as Baba writes it.</p>
        )}
      </div>
      <p className="shrink-0 border-t border-border px-3 py-2 text-[11px] leading-snug text-subtle">
        Built from the files as Baba writes them; photos show as placeholders. The preview link in the chat is the finished website.
      </p>
    </div>
  );
}
