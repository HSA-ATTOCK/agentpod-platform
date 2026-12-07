"use client";

import { Fingerprint, X } from "lucide-react";
import { useEffect, useState } from "react";
import { needsTwoFactor } from "@/lib/auth/client";
import { addPasskey, deviceHasBuiltInPasskeys, listPasskeys, passkeyOnDevice } from "@/lib/auth/passkeys";

const DISMISSED_KEY = "baba:passkey-prompt-dismissed";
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
 * "Sign in with your fingerprint or face next time": a one-tap offer to add a passkey, shown on
 * devices with built-in unlock (phones, most laptops) when this device doesn't have a Baba passkey yet.
 * Not now hides it for a month; Profile → Passkeys always has the same button.
 */
export function PasskeyPrompt() {
  const [mode, setMode] = useState<"hidden" | "offer" | "done">("hidden");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (passkeyOnDevice() || recentlyDismissed()) return;
      if (!(await deviceHasBuiltInPasskeys())) return;
      // Passkeys switched off in Supabase, or the person still owes the authenticator code: don't offer
      if (await needsTwoFactor()) return;
      const result = await listPasskeys();
      if (cancelled || !("passkeys" in result) || result.passkeys.length > 0) return;
      setMode("offer");
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function dismiss() {
    try {
      window.localStorage.setItem(DISMISSED_KEY, String(Date.now()));
    } catch {
      // Private browsing: it shows again next time
    }
    setMode("hidden");
  }

  async function setUp() {
    setBusy(true);
    setError(null);
    const result = await addPasskey();
    setBusy(false);
    if (result.ok) setMode("done");
    else if (result.error) setError(result.error);
  }

  if (mode === "hidden") return null;

  return (
    <div role="region" aria-label="Set up a passkey" className="flex items-center gap-3 border-b border-accent/20 bg-accent/10 px-4 py-2.5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
        <Fingerprint aria-hidden="true" className="size-5" />
      </span>
      <div className="min-w-0 flex-1 text-xs">
        {mode === "done" ? (
          <>
            <p className="font-semibold text-foreground">Passkey added</p>
            <p className="text-muted">Next time, tap “Sign in with a passkey” and use your fingerprint or face.</p>
          </>
        ) : (
          <>
            <p className="font-semibold text-foreground">Sign in with your fingerprint or face</p>
            <p className="text-muted">{error ?? "Add a passkey to this device: no password to type next time."}</p>
          </>
        )}
      </div>
      {mode === "offer" && (
        <button
          type="button"
          onClick={() => void setUp()}
          disabled={busy}
          className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-control bg-accent px-3 text-xs font-semibold text-accent-foreground disabled:opacity-60"
        >
          {busy ? "Waiting…" : "Set up"}
        </button>
      )}
      <button
        type="button"
        onClick={mode === "done" ? () => setMode("hidden") : dismiss}
        aria-label={mode === "done" ? "Close" : "Not now"}
        className="flex size-10 shrink-0 items-center justify-center rounded-control text-muted hover:text-foreground"
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}
