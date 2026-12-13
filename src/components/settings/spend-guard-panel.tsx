"use client";

import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, selectClasses } from "@/components/ui/input";

export type GuardStatusView = {
  ready: boolean;
  setting: number | null;
  resumedAt: string | null;
  check: { tripped: boolean; lastHourCents: number; limitCents: number | null; usualHourCents: number } | null;
};

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
type Mode = "auto" | "fixed" | "off";
const modeOf = (setting: number | null): Mode => (setting === null ? "auto" : setting === 0 ? "off" : "fixed");

/** Settings → AI & spending → Spending guard: automatic, a fixed amount an hour, or off; Resume after a pause. */
export function SpendGuardPanel({ workspaceId, canManage, initial }: { workspaceId: string; canManage: boolean; initial: GuardStatusView }) {
  const [status, setStatus] = useState(initial);
  const [mode, setMode] = useState<Mode>(modeOf(initial.setting));
  const [amount, setAmount] = useState(initial.setting && initial.setting > 0 ? String(initial.setting) : "25");
  const [busy, setBusy] = useState<"save" | "resume" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const check = status.check;

  async function send(method: "PATCH" | "POST", body: object, kind: "save" | "resume") {
    setBusy(kind);
    setMessage(null);
    try {
      const response = await fetch(`/api/workspaces/${workspaceId}/spend-guard`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await response.json().catch(() => ({}))) as Partial<GuardStatusView> & { error?: string };
      if (!response.ok || data.ready === undefined) {
        setMessage({ ok: false, text: data.error ?? `The server answered ${response.status}.` });
        return;
      }
      setStatus(data as GuardStatusView);
      setMessage({ ok: true, text: kind === "resume" ? "Resumed. Spending from now on counts towards the guard." : "Saved." });
    } catch {
      setMessage({ ok: false, text: "Couldn't reach the server. Check your connection and try again." });
    } finally {
      setBusy(null);
    }
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (mode === "auto") return send("PATCH", { hourlyUsd: null }, "save");
    if (mode === "off") return send("PATCH", { hourlyUsd: 0 }, "save");
    const usd = Number(amount);
    if (!Number.isFinite(usd) || usd < 1 || usd > 10_000) {
      setMessage({ ok: false, text: "Enter an hourly amount between $1 and $10,000." });
      return;
    }
    return send("PATCH", { hourlyUsd: Math.round(usd * 100) / 100 }, "save");
  }

  return (
    <div className="space-y-3 rounded-xl border border-border bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        {check?.tripped ? <ShieldAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger" /> : <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />}
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">Spending guard</h3>
          <p className="text-xs text-muted">
            Pauses new work if an hour costs far more than usual, so a runaway task can&apos;t run up a big bill. Owners and admins get a notice and an email.
          </p>
        </div>
      </div>
      {!status.ready ? (
        <p className="text-xs text-muted">Needs the database update 20270121090000_spend_guards.sql (Admin → System health shows how to run it). Until then the guard is off.</p>
      ) : (
        <>
          {check && (
            <p role="status" className="text-sm text-foreground">
              Last hour: <span className="font-semibold">{money(check.lastHourCents)}</span>
              {check.limitCents !== null ? ` of ${money(check.limitCents)}` : " (guard off)"} · usual hour {money(check.usualHourCents)}
            </p>
          )}
          {check?.tripped && (
            <Alert variant="error" title="Paused by the spending guard">
              New chats, workflows and custom agents are paused. If this spending was expected, press Resume.
              {canManage && (
                <div className="mt-3">
                  <Button size="sm" onClick={() => send("POST", { action: "resume" }, "resume")} disabled={busy !== null}>
                    {busy === "resume" ? "Resuming…" : "Resume"}
                  </Button>
                </div>
              )}
            </Alert>
          )}
          <form noValidate onSubmit={save} className="space-y-3">
            <fieldset disabled={!canManage || busy !== null} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="guard-mode" className="mb-1.5 block text-sm font-medium text-foreground">
                  Guard
                </label>
                <select id="guard-mode" className={selectClasses} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                  <option value="auto">Automatic (recommended)</option>
                  <option value="fixed">A fixed amount an hour</option>
                  <option value="off">Off</option>
                </select>
                <p className="mt-1.5 text-xs text-muted">Automatic pauses at 5× your usual hour, never below $10.</p>
              </div>
              {mode === "fixed" && (
                <Input id="guard-amount" type="number" min="1" step="1" label="Pause above ($ an hour)" value={amount} onChange={(e) => setAmount(e.target.value)} />
              )}
            </fieldset>
            {canManage && (
              <Button size="sm" type="submit" variant="secondary" disabled={busy !== null}>
                {busy === "save" ? "Saving…" : "Save guard"}
              </Button>
            )}
          </form>
        </>
      )}
      {message && (
        <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-sm text-success" : "text-sm text-danger"}>
          {message.text}
        </p>
      )}
    </div>
  );
}
