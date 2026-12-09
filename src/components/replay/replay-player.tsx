"use client";

import { Check, CircleDashed, FastForward, FileText, Globe, Pause, Play, RotateCcw, ShieldCheck, Timer, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BabaAvatar } from "@/components/ask/baba-avatar";
import { MarkdownReply } from "@/components/ask/markdown-reply";
import { ButtonLink } from "@/components/ui/button";
import { routes } from "@/config/routes";
import { formatDuration, replayDelay, type ReplayItem } from "@/lib/replay";
import { cn } from "@/lib/utils";

const SPEEDS = [1, 2, 4] as const;

const MOTION = "(prefers-reduced-motion: reduce)";
function subscribeMotion(onChange: () => void) {
  const query = window.matchMedia(MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
const prefersLessMotion = () => window.matchMedia(MOTION).matches;

function UserBubble({ item }: { item: Extract<ReplayItem, { kind: "user" }> }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-accent/15 px-4 py-2.5 text-sm text-foreground">
        <p className="whitespace-pre-wrap wrap-anywhere">{item.text}</p>
        {item.files > 0 && <p className="mt-1 text-xs text-muted">+ {item.files === 1 ? "1 file" : `${item.files} files`} attached</p>}
      </div>
    </div>
  );
}

function Steps({ item, speed }: { item: Extract<ReplayItem, { kind: "steps" }>; speed: number }) {
  return (
    <div className="rounded-card border border-border bg-surface p-3 sm:p-4">
      <p className="text-sm font-semibold text-foreground">{item.title}</p>
      <ol className="mt-2 space-y-1.5">
        {item.steps.map((step, i) => (
          <li key={i} className="replay-in flex items-start gap-2 text-sm" style={{ animationDelay: `${(i * 380) / speed}ms` }}>
            <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full", step.status === "failed" ? "bg-danger/15 text-danger" : step.status === "done" ? "bg-accent/15 text-accent" : "text-subtle")}>
              {step.status === "failed" ? <X aria-hidden="true" className="size-3" /> : step.status === "done" ? <Check aria-hidden="true" className="size-3" /> : <CircleDashed aria-hidden="true" className="size-3" />}
            </span>
            <span className="min-w-0 flex-1 text-muted">
              {step.label}
              {step.agent && <span className="ml-1.5 rounded-full border border-border px-1.5 py-px text-[11px] text-subtle">{step.agent}</span>}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function BabaSays({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <BabaAvatar size="sm" className="shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function Item({ item, speed }: { item: ReplayItem; speed: number }) {
  switch (item.kind) {
    case "user":
      return <UserBubble item={item} />;
    case "steps":
      return (
        <BabaSays>
          <Steps item={item} speed={speed} />
        </BabaSays>
      );
    case "reply":
      return (
        <BabaSays>
          <MarkdownReply text={item.text} />
        </BabaSays>
      );
    case "files":
      return (
        <div className="ml-11">
          <p className="mb-1.5 text-xs font-medium text-subtle">Made {item.names.length === 1 ? "a file" : `${item.names.length} files`}</p>
          <ul className="flex flex-wrap gap-2">
            {item.names.map((name, i) => (
              <li key={i} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-xs text-foreground">
                <FileText aria-hidden="true" className="size-3.5 text-accent" /> {name}
              </li>
            ))}
          </ul>
        </div>
      );
    case "sources":
      return item.sources.length ? (
        <div className="ml-11">
          <p className="mb-1.5 text-xs font-medium text-subtle">Sources</p>
          <ul className="flex flex-wrap gap-2">
            {item.sources.slice(0, 12).map((s, i) => (
              <li key={i}>
                <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" title={s.title} className="inline-flex max-w-64 items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-xs text-foreground hover:border-border-strong">
                  <Globe aria-hidden="true" className="size-3.5 shrink-0 text-subtle" />
                  <span className="truncate">{s.domain || s.title}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null;
    case "choices":
      return (
        <BabaSays>
          <div className="rounded-card border border-border bg-surface p-3 sm:p-4">
            <p className="text-sm font-semibold text-foreground">{item.question}</p>
            <ul className="mt-2 grid gap-2 sm:grid-cols-3">
              {item.options.map((o, i) => (
                <li key={i} className={cn("rounded-xl border p-3 text-sm", item.chosen === i ? "border-accent ring-2 ring-accent/50" : "border-border", item.chosen !== undefined && item.chosen !== i && "opacity-60")}>
                  <p className="font-semibold text-foreground">
                    {i + 1}. {o.title}
                  </p>
                  {o.description && <p className="mt-0.5 text-xs text-muted">{o.description}</p>}
                  {o.text && <p className="mt-1 text-xs text-foreground">{o.text}</p>}
                  {item.chosen === i && <p className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-accent"><Check aria-hidden="true" className="size-3" /> Picked</p>}
                </li>
              ))}
            </ul>
          </div>
        </BabaSays>
      );
    case "note":
      return (
        <p className="ml-11 inline-flex items-center gap-1.5 text-xs text-muted">
          <ShieldCheck aria-hidden="true" className="size-3.5 text-subtle" /> {item.text}
        </p>
      );
    case "time":
      return (
        <p className="ml-11 inline-flex items-center gap-1.5 text-xs text-subtle">
          <Timer aria-hidden="true" className="size-3.5" /> Done in {formatDuration(item.seconds)}
        </p>
      );
  }
}

/**
 * Plays a shared chat back one message at a time, like watching Baba work: play, pause, faster,
 * start again or show everything at once.
 */
export function ReplayPlayer({ title, createdAt, items }: { title: string; createdAt: string; items: ReplayItem[] }) {
  const [count, setCount] = useState(0);
  const [running, setRunning] = useState(true);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  // Visitors who asked for less motion get the whole chat at once, until they press a control
  const reduced = useSyncExternalStore(subscribeMotion, prefersLessMotion, () => false);
  const [touched, setTouched] = useState(false);
  const still = reduced && !touched;
  const shown = still ? items.length : count;
  const playing = still ? false : running;
  const list = useRef<HTMLOListElement>(null);
  const done = shown >= items.length;

  function control(next: { count?: number; running?: boolean }) {
    setTouched(true);
    if (next.count !== undefined) setCount(next.count);
    if (next.running !== undefined) setRunning(next.running);
  }

  useEffect(() => {
    if (!playing || done) return;
    const wait = shown === 0 ? 600 : replayDelay(items[shown - 1]) / speed;
    const timer = setTimeout(() => setCount((n) => n + 1), wait);
    return () => clearTimeout(timer);
  }, [playing, done, shown, speed, items]);

  // Follow along as new messages appear
  useEffect(() => {
    if (!playing || shown === 0) return;
    list.current?.children[shown - 1]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [shown, playing]);

  const date = new Date(createdAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  const progress = items.length ? Math.round((Math.min(shown, items.length) / items.length) * 100) : 100;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12">
      <header className="mb-6">
        <p className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-xs font-medium text-accent">
          <Play aria-hidden="true" className="size-3" /> Replay
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">{title}</h1>
        <p className="mt-1 text-sm text-muted">How Baba did this task, step by step. Shared {date}. Files and private details aren&apos;t included.</p>
      </header>

      <div className="sticky top-16 z-10 mb-6 rounded-card border border-border bg-background/90 p-2 backdrop-blur">
        <div className="flex flex-wrap items-center gap-2">
          {done ? (
            <button type="button" onClick={() => control({ count: 0, running: true })} className="inline-flex h-10 items-center gap-1.5 rounded-control bg-accent px-3 text-sm font-semibold text-accent-foreground hover:bg-accent-hover">
              <RotateCcw aria-hidden="true" className="size-4" /> Watch again
            </button>
          ) : (
            <button type="button" onClick={() => control({ count: shown, running: !playing })} className="inline-flex h-10 items-center gap-1.5 rounded-control bg-accent px-3 text-sm font-semibold text-accent-foreground hover:bg-accent-hover">
              {playing ? <Pause aria-hidden="true" className="size-4" /> : <Play aria-hidden="true" className="size-4" />}
              {playing ? "Pause" : "Play"}
            </button>
          )}
          <div role="group" aria-label="Speed" className="inline-flex rounded-control border border-border">
            {SPEEDS.map((s) => (
              <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} className={cn("h-10 min-w-11 px-2 text-sm first:rounded-l-control last:rounded-r-control", speed === s ? "bg-surface-raised font-semibold text-foreground" : "text-muted hover:text-foreground")}>
                {s}×
              </button>
            ))}
          </div>
          {!done && (
            <button type="button" onClick={() => control({ count: items.length, running: false })} className="inline-flex h-10 items-center gap-1.5 rounded-control px-3 text-sm text-muted hover:bg-surface-raised hover:text-foreground">
              <FastForward aria-hidden="true" className="size-4" /> Show all
            </button>
          )}
          <span className="ml-auto pr-1 text-xs tabular-nums text-subtle" aria-live="polite">
            {Math.min(shown, items.length)} of {items.length}
          </span>
        </div>
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-raised" aria-hidden="true">
          <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${progress}%` }} />
        </div>
      </div>

      <ol ref={list} className="space-y-5">
        {items.slice(0, shown).map((item) => (
          <li key={item.id} className="replay-in">
            <Item item={item} speed={speed} />
          </li>
        ))}
      </ol>
      {items.length === 0 && <p className="text-sm text-muted">This chat has nothing to replay yet.</p>}

      {done && items.length > 0 && (
        <aside className="replay-in mt-10 rounded-card border border-border bg-surface p-5 text-center">
          <BabaAvatar size="lg" className="mx-auto mb-3" />
          <p className="text-base font-semibold text-foreground">Want Baba to do tasks like this for you?</p>
          <p className="mt-1 text-sm text-muted">Describe a task in plain words. Baba plans it, does the work and asks before anything sensitive.</p>
          <ButtonLink href={routes.signUp} className="mt-4">
            Try Baba
          </ButtonLink>
        </aside>
      )}
    </div>
  );
}
