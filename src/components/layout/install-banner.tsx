"use client";

import { Download, Share, SquarePlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isIos, isStandalone } from "@/lib/pwa/client";

/** Chrome / Edge / Samsung Internet on Android: the browser's own "Install app" prompt. */
type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
/** Kept by a small script in the root layout when the offer came before this code was ready. */
type WithEarlyOffer = Window & { __babaInstall?: InstallPromptEvent | null };

const DISMISSED_KEY = "baba:install-dismissed";
const ASK_AGAIN_AFTER = 30 * 24 * 60 * 60 * 1000; // a month

function recentlyDismissed() {
  try {
    const at = Number(window.localStorage.getItem(DISMISSED_KEY));
    return Number.isFinite(at) && Date.now() - at < ASK_AGAIN_AFTER;
  } catch {
    return false;
  }
}

/**
 * "Add Baba to your Home Screen" on phones and tablets that aren't using the installed app yet.
 * Android gets a one-tap Install button; iPhone / iPad get the two Safari steps (Apple has no button).
 */
export function InstallBanner() {
  const [mode, setMode] = useState<"hidden" | "android" | "ios">("hidden");
  const promptRef = useRef<InstallPromptEvent | null>(null);

  useEffect(() => {
    const phoneOrTablet = window.matchMedia("(pointer: coarse)").matches;
    if (isStandalone() || !phoneOrTablet || recentlyDismissed()) return;

    function onPrompt(event: Event) {
      event.preventDefault(); // we show our own banner instead of the browser's mini bar
      promptRef.current = event as InstallPromptEvent;
      setMode("android");
    }
    function onInstalled() {
      promptRef.current = null;
      setMode("hidden");
    }
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    // An offer that came before this code was ready (kept by the root layout's script)
    const early = (window as WithEarlyOffer).__babaInstall;
    const earlyTimer = early ? window.setTimeout(() => onPrompt(early), 0) : undefined;

    // iPhone / iPad Safari: no install event exists, so explain the steps (other iOS browsers can't add apps on older iOS)
    const ua = navigator.userAgent;
    const iosSafari = isIos() && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
    const timer = iosSafari ? window.setTimeout(() => setMode("ios"), 2000) : undefined;

    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      window.clearTimeout(timer);
      window.clearTimeout(earlyTimer);
    };
  }, []);

  function dismiss() {
    try {
      window.localStorage.setItem(DISMISSED_KEY, String(Date.now()));
    } catch {
      // Private browsing: it just shows again next time
    }
    setMode("hidden");
  }

  async function install() {
    const prompt = promptRef.current;
    if (!prompt) return;
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    // An offer can be used once
    promptRef.current = null;
    (window as WithEarlyOffer).__babaInstall = null;
    if (outcome === "accepted") setMode("hidden");
    else dismiss();
  }

  if (mode === "hidden") return null;

  return (
    <div role="region" aria-label="Install Baba" className="flex items-center gap-3 border-b border-accent/20 bg-accent/10 px-4 py-2.5">
      {/* eslint-disable-next-line @next/next/no-img-element -- tiny static icon */}
      <img src="/icons/icon-192.png" alt="" className="size-9 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1 text-xs">
        <p className="font-semibold text-foreground">Get the Baba app</p>
        {mode === "android" ? (
          <p className="text-muted">Opens full screen and sends you notifications.</p>
        ) : (
          <p className="text-muted">
            Tap Share <Share aria-label="(the square with an arrow)" className="inline size-3.5 align-text-bottom" /> then{" "}
            <span className="font-medium text-foreground">Add to Home Screen</span>{" "}
            <SquarePlus aria-hidden="true" className="inline size-3.5 align-text-bottom" />
          </p>
        )}
      </div>
      {mode === "android" && (
        <button
          type="button"
          onClick={() => void install()}
          className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-control bg-accent px-3 text-xs font-semibold text-accent-foreground"
        >
          <Download aria-hidden="true" className="size-4" />
          Install
        </button>
      )}
      <button type="button" onClick={dismiss} aria-label="Not now" className="flex size-10 shrink-0 items-center justify-center rounded-control text-muted hover:text-foreground">
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}
