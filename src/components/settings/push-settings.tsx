"use client";

import { BellRing, Share, SquarePlus } from "lucide-react";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { deviceName, isIos, isStandalone, registerServiceWorker, urlBase64ToBytes } from "@/lib/pwa/client";

type State =
  | { kind: "loading" }
  | { kind: "unsupported" }
  | { kind: "ios-install" } // iPhone / iPad: only works once Baba is on the Home Screen
  | { kind: "not-configured" }
  | { kind: "denied" }
  | { kind: "off"; publicKey: string }
  | { kind: "on"; publicKey: string; subscription: PushSubscription };

/** "This device" card: turn phone / computer notifications on or off, and send a test. */
export function PushSettings() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState<"on" | "off" | "test" | null>(null);
  const { toast, showToast } = useToast();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
      if (!supported) return setState({ kind: isIos() && !isStandalone() ? "ios-install" : "unsupported" });
      const response = await fetch("/api/push").catch(() => null);
      const info = (await response?.json().catch(() => null)) as { configured?: boolean; publicKey?: string | null } | null;
      if (cancelled) return;
      if (!info?.configured || !info.publicKey) return setState({ kind: "not-configured" });
      if (Notification.permission === "denied") return setState({ kind: "denied" });
      const registration = await registerServiceWorker();
      const subscription = await registration?.pushManager.getSubscription();
      if (cancelled) return;
      if (subscription) {
        // Make sure the server has it for whoever is signed in now (e.g. after switching accounts)
        void save(subscription);
        setState({ kind: "on", publicKey: info.publicKey, subscription });
      } else {
        setState({ kind: "off", publicKey: info.publicKey });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(subscription: PushSubscription) {
    const response = await fetch("/api/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: subscription.toJSON(), device: deviceName() }),
    });
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error ?? "Couldn't turn on notifications.");
    }
  }

  async function turnOn() {
    if (state.kind !== "off") return;
    setBusy("on");
    try {
      // Must be asked straight from the tap (iPhone requires it)
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState({ kind: permission === "denied" ? "denied" : "off", publicKey: state.publicKey });
        return;
      }
      const registration = await registerServiceWorker();
      if (!registration) throw new Error("Couldn't start notifications in this browser.");
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(state.publicKey) }));
      await save(subscription);
      setState({ kind: "on", publicKey: state.publicKey, subscription });
      showToast("Notifications are on for this device.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Couldn't turn on notifications.");
    } finally {
      setBusy(null);
    }
  }

  async function turnOff() {
    if (state.kind !== "on") return;
    setBusy("off");
    const { endpoint } = state.subscription;
    await state.subscription.unsubscribe().catch(() => false);
    await fetch("/api/push", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint }) }).catch(() => null);
    setState({ kind: "off", publicKey: state.publicKey });
    setBusy(null);
    showToast("Notifications are off for this device.");
  }

  async function test() {
    setBusy("test");
    const response = await fetch("/api/push?test=1", { method: "POST" }).catch(() => null);
    const data = (await response?.json().catch(() => ({}))) as { error?: string } | undefined;
    setBusy(null);
    showToast(response?.ok ? "Sent. It should arrive in a few seconds." : (data?.error ?? "Couldn't send a test."));
  }

  return (
    <div className="rounded-xl border border-border bg-surface-raised p-4">
      {toast}
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
          <BellRing aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-sm font-medium text-foreground">Notifications on this device</p>
            <p className="text-xs text-muted">
              {state.kind === "on"
                ? "On. Baba tells you here when a task finishes, fails, or needs your OK."
                : "Get a notification on this phone or computer when a task finishes, fails, or needs your OK, even when Baba is closed."}
            </p>
          </div>

          {state.kind === "loading" && <p className="text-xs text-subtle">Checking…</p>}
          {state.kind === "unsupported" && (
            <p className="text-xs text-muted">This browser can&apos;t show notifications. Try Chrome, Edge, Firefox or Safari.</p>
          )}
          {state.kind === "not-configured" && <p className="text-xs text-muted">Notifications aren&apos;t set up on the server yet.</p>}
          {state.kind === "ios-install" && (
            <div className="space-y-1.5 text-xs text-muted">
              <p className="font-medium text-foreground">On iPhone and iPad, add Baba to your Home Screen first:</p>
              <ol className="list-decimal space-y-1 pl-4">
                <li>
                  In Safari, tap Share <Share aria-label="(the square with an arrow)" className="inline size-3.5 align-text-bottom" />
                </li>
                <li>
                  Tap <span className="font-medium text-foreground">Add to Home Screen</span>{" "}
                  <SquarePlus aria-hidden="true" className="inline size-3.5 align-text-bottom" />
                </li>
                <li>Open Baba from the Home Screen and come back here.</li>
              </ol>
            </div>
          )}
          {state.kind === "denied" && (
            <Alert variant="warning">
              Notifications are blocked for Baba on this device. Allow them in your browser&apos;s site settings (on a phone: Settings →
              Notifications → Baba), then reload this page.
            </Alert>
          )}
          {state.kind === "off" && (
            <Button size="sm" onClick={() => void turnOn()} loading={busy === "on"} loadingText="Turning on…">
              Turn on notifications
            </Button>
          )}
          {state.kind === "on" && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => void test()} loading={busy === "test"} loadingText="Sending…">
                Send a test
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void turnOff()} loading={busy === "off"} loadingText="Turning off…">
                Turn off on this device
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
