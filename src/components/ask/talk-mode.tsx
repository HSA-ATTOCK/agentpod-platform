"use client";

import { Mic, MicOff, Square, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { currentActivity } from "@/lib/chat-activity";
import { isEcho, replyToRead, spokenText, voiceCommand, waitingForOk } from "@/lib/talk";
import { cn } from "@/lib/utils";
import type { ChatItem } from "@/types/chat";

/** The browser's speech recognition (Chrome, Edge, Safari). The audio stays with the browser. */
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
};
type RecognitionCtor = new () => Recognition;

export function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

type Phase = "listening" | "working" | "speaking" | "waiting_ok" | "paused" | "error";

/** How long a pause in speech means "I've finished", before it's sent. */
const END_OF_SPEECH_MS = 1300;
/** At most this often, Baba says what it's doing during a long task. */
const PROGRESS_EVERY_MS = 25_000;

const LABEL: Record<Phase, string> = {
  listening: "Listening…",
  working: "Baba is working…",
  speaking: "Baba is talking. Talk to interrupt.",
  waiting_ok: "Waiting for your OK on screen",
  paused: "Microphone paused",
  error: "Talk mode stopped",
};

function pickVoice(lang: string) {
  const voices = typeof speechSynthesis !== "undefined" ? speechSynthesis.getVoices() : [];
  const base = lang.split("-")[0];
  const same = voices.filter((v) => v.lang === lang || v.lang.startsWith(`${base}-`) || v.lang === base);
  return same.find((v) => /natural|neural|enhanced|premium|google|samantha|daniel|aria|jenny/i.test(v.name)) ?? same.find((v) => v.localService) ?? same[0] ?? null;
}

/**
 * Hands-free conversation with Baba: it listens, sends what you say when you pause, and reads
 * its reply out loud, then listens again. Talk while it's speaking to interrupt it. Steps that
 * need an OK are approved on screen, never by voice. Say "goodbye" (or press End) to stop.
 */
export function TalkMode({
  items,
  working,
  onSend,
  onStopTask,
  onClose,
}: {
  items: readonly ChatItem[];
  working: boolean;
  onSend: (text: string) => void;
  onStopTask: () => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("speaking");
  const [heard, setHeard] = useState("");
  const [caption, setCaption] = useState("");
  const [spokenUpTo, setSpokenUpTo] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);

  const phaseRef = useRef<Phase>("speaking");
  const recognition = useRef<Recognition | null>(null);
  const silence = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const speakingText = useRef("");
  const closed = useRef(false);
  /** The turn we're waiting on: how many messages the person had sent, and whether it started. */
  const waiting = useRef<{ users: number; sawWorking: boolean; since: number } | null>(null);
  const lastProgress = useRef(0);
  const lastLabel = useRef("");
  const restarts = useRef(0);
  // The latest chat and callbacks, for the microphone's handlers (they outlive a render)
  const latest = useRef({ items, onSend, onStopTask, onClose });
  useEffect(() => {
    latest.current = { items, onSend, onStopTask, onClose };
  });
  const lang = typeof navigator !== "undefined" ? navigator.language || "en-US" : "en-US";

  const go = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const stopListening = useCallback(() => {
    clearTimeout(silence.current);
    const r = recognition.current;
    recognition.current = null;
    if (!r) return;
    r.onresult = null;
    r.onend = null;
    r.onerror = null;
    try {
      r.abort();
    } catch {
      // already stopped
    }
  }, []);

  // listen() and speak() call each other; refs keep them stable
  const listenRef = useRef<(barge?: boolean) => void>(() => {});
  const speakRef = useRef<(text: string, after?: "listen" | "nothing") => void>(() => {});

  const finish = useCallback(
    (text: string) => {
      const said = text.trim();
      stopListening();
      setHeard("");
      if (!said) return listenRef.current();
      const command = voiceCommand(said);
      if (command === "end") {
        speakRef.current("Okay, talk soon.", "nothing");
        setTimeout(() => !closed.current && latest.current.onClose(), 1600);
        return;
      }
      if (command === "quiet") return listenRef.current();
      if (command === "stop_task") {
        latest.current.onStopTask();
        return speakRef.current("Okay, I've stopped the task.");
      }
      const users = latest.current.items.filter((i) => i.type === "user").length;
      waiting.current = { users: users + 1, sawWorking: false, since: Date.now() };
      lastProgress.current = Date.now();
      setCaption("");
      go("working");
      latest.current.onSend(said);
    },
    [go, stopListening],
  );

  const listen = useCallback(
    (barge = false) => {
      if (closed.current) return;
      const Ctor = recognitionCtor();
      if (!Ctor) {
        setError("This browser can't listen. Try Chrome, Edge or Safari.");
        return go("error");
      }
      stopListening();
      const r = new Ctor();
      r.lang = lang;
      r.continuous = true;
      r.interimResults = true;
      // While Baba talks, the microphone also hears Baba: that part is skipped
      let ignoreBefore = 0;
      r.onresult = (event) => {
        let text = "";
        for (let i = ignoreBefore; i < event.results.length; i++) text += event.results[i][0].transcript;
        if (phaseRef.current === "speaking") {
          if (isEcho(text, speakingText.current)) {
            ignoreBefore = event.results.length;
            return;
          }
          // The person is talking over Baba: listen (first, so the end of the speech doesn't restart it), then stop talking
          go("listening");
          if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
        }
        if (phaseRef.current !== "listening") return;
        setHeard(text);
        restarts.current = 0;
        clearTimeout(silence.current);
        if (text.trim()) silence.current = setTimeout(() => finish(text), END_OF_SPEECH_MS);
      };
      r.onerror = (event) => {
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          stopListening();
          setError("Microphone access is blocked. Allow it in the browser's site settings, then try again.");
          go("error");
        }
      };
      r.onend = () => {
        // The browser stops listening after a quiet spell: start again while it's our turn to listen
        if (recognition.current !== r || closed.current) return;
        recognition.current = null;
        if (phaseRef.current === "listening" && restarts.current++ < 30) setTimeout(() => listenRef.current(), 250);
      };
      recognition.current = r;
      try {
        r.start();
      } catch {
        // already started
      }
      if (!barge) go("listening");
    },
    [finish, go, lang, stopListening],
  );

  const speak = useCallback(
    (text: string, after: "listen" | "nothing" = "listen") => {
      if (closed.current) return;
      setCaption(text);
      setSpokenUpTo(0);
      speakingText.current = text;
      const next = () => {
        setLevel(0);
        if (closed.current || phaseRef.current !== "speaking") return;
        if (after === "listen") listen();
      };
      if (typeof speechSynthesis === "undefined" || !text) {
        go("speaking");
        setTimeout(next, 400);
        return;
      }
      speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      const voice = pickVoice(lang);
      if (voice) utterance.voice = voice;
      utterance.rate = 1.03;
      utterance.onboundary = (event) => {
        setSpokenUpTo(event.charIndex + (event.charLength || 0));
        setLevel((l) => (l > 0.5 ? 0.35 : 1));
      };
      utterance.onend = () => {
        setSpokenUpTo(text.length);
        next();
      };
      utterance.onerror = () => next();
      go("speaking");
      speechSynthesis.speak(utterance);
      // Listen at the same time, so talking interrupts it
      if (after === "listen") listen(true);
    },
    [go, lang, listen],
  );

  useEffect(() => {
    listenRef.current = listen;
    speakRef.current = speak;
  }, [listen, speak]);

  // Start: say hello, then listen
  useEffect(() => {
    closed.current = false;
    const start = setTimeout(() => speakRef.current(items.some((i) => i.type === "user") ? "I'm listening." : "Hi, I'm listening. What can I do for you?"), 50);
    return () => {
      clearTimeout(start);
      closed.current = true;
      clearTimeout(silence.current);
      if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
      const r = recognition.current;
      recognition.current = null;
      if (r) {
        r.onend = null;
        try {
          r.abort();
        } catch {
          // stopped
        }
      }
    };
    // Only when talk mode opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Baba's turn: say what it's doing on long tasks, ask for OKs on screen, then read the reply
  useEffect(() => {
    const turn = waiting.current;
    if (!turn) return;
    if (working) {
      turn.sawWorking = true;
      if (phaseRef.current === "waiting_ok") go("working");
      const activity = currentActivity(items as ChatItem[]);
      const label = activity ? `${activity.verb} ${activity.rest}`.trim() : "";
      if (label && label !== lastLabel.current && Date.now() - lastProgress.current > PROGRESS_EVERY_MS && phaseRef.current === "working") {
        lastLabel.current = label;
        lastProgress.current = Date.now();
        if (typeof speechSynthesis !== "undefined") {
          const u = new SpeechSynthesisUtterance(`Still working. ${label}.`);
          u.lang = lang;
          const voice = pickVoice(lang);
          if (voice) u.voice = voice;
          speechSynthesis.speak(u);
        }
      }
      return;
    }
    const users = items.filter((i) => i.type === "user").length;
    const reply = replyToRead(items);
    // Not started yet (the message is on its way), unless it already has an answer
    if (!turn.sawWorking && !(users >= turn.users && reply) && Date.now() - turn.since < 8000) return;
    if (waitingForOk(items)) {
      if (phaseRef.current !== "waiting_ok") {
        go("waiting_ok");
        speakRef.current("I need your OK for a step. Please check the screen.", "nothing");
        setTimeout(() => phaseRef.current === "speaking" && go("waiting_ok"), 3500);
      }
      return;
    }
    waiting.current = null;
    speakRef.current(spokenText(reply) || "Done. It's in the chat.");
  }, [go, items, lang, working]);

  // Leaving the page or switching app pauses the microphone
  useEffect(() => {
    function onVisibility() {
      if (document.visibilityState === "hidden" && phaseRef.current === "listening") {
        stopListening();
        go("paused");
      }
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("keydown", onKey);
    };
  }, [go, onClose, stopListening]);

  function interrupt() {
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    listen();
  }

  function toggleMic() {
    if (phase === "paused" || phase === "error") {
      setError(null);
      restarts.current = 0;
      listen();
    } else {
      stopListening();
      if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
      go("paused");
    }
  }

  const activity = working ? currentActivity(items as ChatItem[]) : null;
  const status = phase === "working" && activity ? `${activity.verb} ${activity.rest}`.trim() : LABEL[phase];

  return (
    <div role="dialog" aria-modal="true" aria-label="Talk to Baba" className="talk-backdrop fixed inset-0 z-50 flex flex-col items-center justify-between px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))]">
      <div className="flex w-full max-w-xl items-center justify-between">
        <p className="text-sm font-semibold text-foreground">Talk to Baba</p>
        <button
          type="button"
          onClick={onClose}
          aria-label="End talk mode"
          className="flex size-10 items-center justify-center rounded-full text-muted transition-colors hover:bg-surface-raised hover:text-foreground"
        >
          <X aria-hidden="true" className="size-5" />
        </button>
      </div>

      <div className="flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-8">
        <button
          type="button"
          onClick={phase === "speaking" ? interrupt : undefined}
          aria-label={phase === "speaking" ? "Interrupt Baba" : status}
          tabIndex={phase === "speaking" ? 0 : -1}
          data-phase={phase}
          className="talk-orb"
          style={{ ["--level" as string]: String(level) }}
        >
          <span className="talk-orb-core" />
          <span className="talk-orb-ring" />
          <span className="talk-orb-ring talk-orb-ring-2" />
        </button>

        <p role="status" aria-live="polite" data-talk-status className={cn("text-center text-sm font-medium", phase === "error" ? "text-danger" : "text-muted", phase === "working" && "baba-shimmer")}>
          {error ?? status}
        </p>

        <div className="min-h-24 w-full text-center">
          {phase === "listening" && heard ? (
            <p data-talk-heard className="text-xl font-medium leading-relaxed text-foreground sm:text-2xl">{heard}</p>
          ) : caption ? (
            <p data-talk-caption className="text-lg leading-relaxed text-subtle sm:text-xl">
              <span className="text-foreground">{caption.slice(0, spokenUpTo)}</span>
              {caption.slice(spokenUpTo)}
            </p>
          ) : phase === "listening" ? (
            <p className="text-sm text-subtle">Say what you need. Pause when you&apos;re done and it&apos;s sent.</p>
          ) : null}
        </div>
      </div>

      <div className="flex w-full max-w-xl flex-col items-center gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={toggleMic}
            aria-label={phase === "paused" || phase === "error" ? "Start listening" : "Pause the microphone"}
            className="flex size-14 items-center justify-center rounded-full border border-border-strong bg-surface text-foreground transition-colors hover:bg-surface-raised"
          >
            {phase === "paused" || phase === "error" ? <Mic aria-hidden="true" className="size-6" /> : <MicOff aria-hidden="true" className="size-6" />}
          </button>
          {working && (
            <button
              type="button"
              onClick={onStopTask}
              aria-label="Stop the task"
              className="flex size-14 items-center justify-center rounded-full border border-border-strong bg-surface text-foreground transition-colors hover:bg-surface-raised"
            >
              <Square aria-hidden="true" className="size-5 fill-current" />
            </button>
          )}
          <button type="button" onClick={onClose} className="h-14 rounded-full bg-danger px-6 text-sm font-semibold text-background transition-opacity hover:opacity-90">
            End
          </button>
        </div>
        <p className="text-center text-xs text-subtle">
          Your voice is turned into text by your browser. Steps that need your OK are approved on screen. Say &ldquo;goodbye&rdquo; to stop.
        </p>
      </div>
    </div>
  );
}
