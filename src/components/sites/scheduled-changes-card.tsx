"use client";

import { CalendarClock, X } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldLabelClasses, inputClasses, selectClasses } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { useToast } from "@/components/ui/toast";
import type { ScheduledUpdate } from "@/lib/sites/schedule-update";

type State = { updates: ScheduledUpdate[]; canManage: boolean; liveAvailable: boolean };

const STATUS: Record<ScheduledUpdate["status"], string> = { pending: "Waiting", running: "Happening now", done: "Done", failed: "Didn't work", cancelled: "Cancelled" };
const TONE: Record<ScheduledUpdate["status"], string> = { pending: "text-info", running: "text-info", done: "text-success", failed: "text-danger", cancelled: "text-subtle" };

/** "2027-12-20T09:00" in the browser's own time zone → an ISO time with that zone's offset. */
function withOffset(local: string) {
  const at = new Date(local);
  if (Number.isNaN(at.getTime())) return "";
  const minutes = -at.getTimezoneOffset();
  const sign = minutes >= 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  return `${local.length === 16 ? `${local}:00` : local}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/**
 * The website page's "Scheduled changes" card: put a version on the preview link or the live
 * website at a later date and time (a holiday page from 20 December, back to normal on 2 January).
 */
export function ScheduledChangesCard({ siteId, versions }: { siteId: string; versions: { version: number; note: string | null }[] }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(String(versions[0]?.version ?? ""));
  const [target, setTarget] = useState<"preview" | "live">("preview");
  const [when, setWhen] = useState("");
  const [note, setNote] = useState("");
  const { toast, showToast } = useToast();
  const api = `/api/sites/${siteId}/schedule`;
  const id = useId();

  const call = useCallback(
    async (method: string, body?: unknown) => {
      const response = await fetch(api, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      const data = (await response.json().catch(() => ({}))) as Partial<State> & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "That didn't work. Please try again.");
      return data as State;
    },
    [api],
  );

  useEffect(() => {
    let live = true;
    call("GET")
      .then((data) => live && setState(data))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [call]);

  async function schedule(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    const runAt = withOffset(when);
    if (!runAt) return setError("Choose a date and time.");
    setBusy(true);
    try {
      setState(await call("POST", { version: Number(version), target, runAt, note }));
      setWhen("");
      setNote("");
      showToast("Scheduled. You'll get a notice when it has run.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    setError("");
    try {
      setState(await call("DELETE", { id }));
      showToast("Cancelled.");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const waiting = state?.updates.filter((u) => u.status === "pending" || u.status === "running").sort((a, b) => a.runAt.localeCompare(b.runAt)) ?? [];
  const past = state?.updates.filter((u) => !waiting.includes(u)).slice(0, 5) ?? [];

  return (
    <Card id="scheduled-changes" className="scroll-mt-20 p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <CalendarClock aria-hidden="true" className="size-4" /> Scheduled changes
      </h2>
      <p className="mt-1 text-xs text-muted">Put a version up at a later date, e.g. a holiday page on 20 December and the normal one back on 2 January. Or ask Baba to set it up.</p>

      {!state && !error && <p className="mt-3 text-sm text-subtle">Loading…</p>}

      {state && (
        <>
          {waiting.length === 0 && past.length === 0 && <p className="mt-3 text-sm text-subtle">Nothing scheduled.</p>}
          {[...waiting, ...past].length > 0 && (
            <ul className="mt-3 space-y-2">
              {[...waiting, ...past].map((u) => (
                <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                  <div className="min-w-0">
                    <p className="text-foreground">
                      Version {u.version} on {u.target === "live" ? "the live website" : "the preview link"}
                    </p>
                    <p className="text-xs text-muted">
                      <LocalTime iso={u.runAt} /> · <span className={TONE[u.status]}>{STATUS[u.status]}</span>
                    </p>
                    {u.error && <p className="mt-1 text-xs text-danger wrap-anywhere">{u.error}</p>}
                  </div>
                  {state.canManage && u.status === "pending" && (
                    <Button size="sm" variant="ghost" onClick={() => cancel(u.id)} aria-label={`Cancel the change to version ${u.version}`}>
                      <X aria-hidden="true" className="size-3.5" /> Cancel
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {state.canManage && versions.length > 0 && (
            <form onSubmit={schedule} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={`${id}-version`} className={fieldLabelClasses}>
                  Version
                </label>
                <select id={`${id}-version`} className={`${selectClasses} mt-1`} value={version} onChange={(e) => setVersion(e.target.value)}>
                  {versions.map((v) => (
                    <option key={v.version} value={v.version}>
                      Version {v.version}
                      {v.note ? `: ${v.note.slice(0, 40)}` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${id}-target`} className={fieldLabelClasses}>
                  Where
                </label>
                <select id={`${id}-target`} className={`${selectClasses} mt-1`} value={target} onChange={(e) => setTarget(e.target.value as "preview" | "live")}>
                  <option value="preview">Preview link</option>
                  {state.liveAvailable && <option value="live">Live website</option>}
                </select>
              </div>
              <div>
                <label htmlFor={`${id}-when`} className={fieldLabelClasses}>
                  When (your time)
                </label>
                <input id={`${id}-when`} type="datetime-local" required className={`${inputClasses} mt-1`} value={when} onChange={(e) => setWhen(e.target.value)} />
              </div>
              <div>
                <label htmlFor={`${id}-note`} className={fieldLabelClasses}>
                  Note (optional)
                </label>
                <input id={`${id}-note`} className={`${inputClasses} mt-1`} maxLength={300} value={note} placeholder="e.g. Christmas opening hours" onChange={(e) => setNote(e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <Button type="submit" size="sm" loading={busy}>
                  Schedule
                </Button>
              </div>
            </form>
          )}
          {!state.canManage && <p className="mt-3 text-xs text-subtle">Only owners and admins can schedule changes.</p>}
        </>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
      {toast}
    </Card>
  );
}
