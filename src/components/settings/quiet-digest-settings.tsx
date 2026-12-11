"use client";

import { CalendarDays, Moon, Newspaper } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { selectClassesFor } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { TIME_ZONES } from "@/config/time-zones";
import type { QuietHours } from "@/lib/push/quiet-hours";
import { getSupabaseBrowser } from "@/lib/supabase/client";

const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

/** This device's time zone (null while the page is drawn on the server). */
function useDeviceTimeZone() {
  return useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
      } catch {
        return null;
      }
    },
    () => null,
  );
}

type Props = {
  quietHours: QuietHours;
  weeklyDigest: boolean;
  /** The monthly "what Baba did" report (the 1st of each month). */
  monthlyReport?: boolean;
  /** The time zone saved on the person's profile (quiet hours and the digest use it). */
  timeZone: string;
  /** Viewers don't get the digest (it shows spending). */
  canGetDigest: boolean;
  /** Called with the new time zone once it's saved, so the rest of the page shows it. */
  onTimeZoneSaved?: (timeZone: string) => void;
};

/** Settings → Notifications: quiet hours for phone notifications, the weekly digest and the monthly report emails. */
export function QuietDigestSettings({ quietHours, weeklyDigest, monthlyReport = false, timeZone, canGetDigest, onTimeZoneSaved }: Props) {
  const { toast, showToast } = useToast();
  const [quiet, setQuiet] = useState(quietHours);
  const [zone, setZone] = useState(timeZone);
  const [digest, setDigest] = useState(weeklyDigest);
  const [monthly, setMonthly] = useState(monthlyReport);
  const [busy, setBusy] = useState<string | null>(null);
  const deviceZone = useDeviceTimeZone();
  const zoneDiffers = deviceZone && deviceZone !== zone && TIME_ZONES.includes(deviceZone);

  async function saveQuiet(next: QuietHours) {
    const previous = quiet;
    setQuiet(next);
    setBusy("quiet");
    const supabase = getSupabaseBrowser();
    const { data } = await supabase.auth.getClaims();
    const userId = data?.claims.sub;
    const { error } = userId ? await supabase.from("profiles").update({ quiet_hours: next }).eq("id", userId) : { error: { message: "Please sign in again." } };
    setBusy(null);
    if (error) {
      setQuiet(previous);
      showToast("Couldn't save quiet hours. Please try again.");
      return;
    }
    showToast(next.enabled ? `Quiet hours on: ${next.from} to ${next.to} (${zone}).` : "Quiet hours off.");
  }

  async function switchToDeviceZone() {
    if (!deviceZone) return;
    setBusy("zone");
    const supabase = getSupabaseBrowser();
    const { data } = await supabase.auth.getClaims();
    const userId = data?.claims.sub;
    const { error } = userId ? await supabase.from("profiles").update({ timezone: deviceZone }).eq("id", userId) : { error: { message: "" } };
    setBusy(null);
    if (error) return showToast("Couldn't change your time zone. You can also change it on your Profile page.");
    setZone(deviceZone);
    onTimeZoneSaved?.(deviceZone);
    showToast(`Time zone set to ${deviceZone}.`);
  }

  async function digestRequest(body: Record<string, unknown>, key: string) {
    setBusy(key);
    try {
      const response = await fetch("/api/digest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await response.json().catch(() => ({}))) as { error?: string; sent?: boolean };
      if (!response.ok) throw new Error(data.error ?? "That didn't work.");
      return data;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "That didn't work.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function saveDigest(on: boolean) {
    setDigest(on);
    const ok = await digestRequest({ action: "save", enabled: on }, "digest");
    if (!ok) setDigest(!on);
    else showToast(on ? "Weekly digest on: every Monday at 08:00." : "Weekly digest off.");
  }

  async function sendDigestNow() {
    const data = await digestRequest({ action: "send_now" }, "digest-now");
    if (data) showToast(data.sent ? "Sent. Check your email." : "Couldn't send it: email isn't set up on this server.");
  }

  async function saveMonthly(on: boolean) {
    setMonthly(on);
    const ok = await digestRequest({ action: "save", enabled: on, kind: "monthly" }, "monthly");
    if (!ok) setMonthly(!on);
    else showToast(on ? "Monthly report on: the 1st of every month at 08:00." : "Monthly report off.");
  }

  async function sendMonthlyNow() {
    const data = await digestRequest({ action: "send_now", kind: "monthly" }, "monthly-now");
    if (data) showToast(data.sent ? "Sent. Check your email." : "Couldn't send it: email isn't set up on this server.");
  }

  return (
    <div className="space-y-3">
      {toast}
      <div className="rounded-xl border border-border p-3.5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 gap-3">
            <Moon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
            <div>
              <p className="text-sm font-medium text-foreground">Quiet hours</p>
              <p className="text-xs text-muted">No phone or computer notifications during these hours. Emails still follow your choices above.</p>
            </div>
          </div>
          <Switch checked={quiet.enabled} disabled={busy === "quiet"} onChange={(on) => void saveQuiet({ ...quiet, enabled: on })} label="Quiet hours" />
        </div>
        {quiet.enabled && (
          <div className="mt-3 space-y-3 pl-7">
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
              <label htmlFor="quiet-from">From</label>
              <select id="quiet-from" value={quiet.from} disabled={busy === "quiet"} onChange={(e) => void saveQuiet({ ...quiet, from: e.target.value })} className={selectClassesFor({ width: "w-auto" })}>
                {TIMES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <label htmlFor="quiet-to">to</label>
              <select id="quiet-to" value={quiet.to} disabled={busy === "quiet"} onChange={(e) => void saveQuiet({ ...quiet, to: e.target.value })} className={selectClassesFor({ width: "w-auto" })}>
                {TIMES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-muted">Still tell me when Baba needs my OK</p>
              <Switch
                checked={quiet.allowUrgent}
                disabled={busy === "quiet"}
                onChange={(on) => void saveQuiet({ ...quiet, allowUrgent: on })}
                label="Still tell me when Baba needs my OK during quiet hours"
              />
            </div>
            <p className="text-xs text-subtle">
              Your time zone: {zone}.{" "}
              {zoneDiffers && (
                <button type="button" onClick={() => void switchToDeviceZone()} disabled={busy === "zone"} className="min-h-10 font-medium text-accent hover:underline">
                  Use this device&apos;s ({deviceZone})
                </button>
              )}
            </p>
          </div>
        )}
      </div>

      {canGetDigest && (
        <div className="rounded-xl border border-border p-3.5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 gap-3">
              <Newspaper aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
              <div>
                <p className="text-sm font-medium text-foreground">Weekly digest</p>
                <p className="text-xs text-muted">An email every Monday at 08:00 ({zone}): the week&apos;s tasks, what they cost, workflow runs and anything waiting for you.</p>
              </div>
            </div>
            <Switch checked={digest} disabled={busy === "digest"} onChange={(on) => void saveDigest(on)} label="Weekly digest" />
          </div>
          <div className="mt-3 flex justify-end">
            <Button size="sm" variant="secondary" onClick={() => void sendDigestNow()} loading={busy === "digest-now"} loadingText="Sending…">
              Send me this week&apos;s now
            </Button>
          </div>
        </div>
      )}

      {canGetDigest && (
        <div className="rounded-xl border border-border p-3.5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 gap-3">
              <CalendarDays aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
              <div>
                <p className="text-sm font-medium text-foreground">Monthly report</p>
                <p className="text-xs text-muted">
                  An email on the 1st of each month at 08:00 ({zone}): what Baba did last month, what it cost, the busiest helpers, files made, websites published and form replies, compared with the month before.
                </p>
              </div>
            </div>
            <Switch checked={monthly} disabled={busy === "monthly"} onChange={(on) => void saveMonthly(on)} label="Monthly report" />
          </div>
          <div className="mt-3 flex justify-end">
            <Button size="sm" variant="secondary" onClick={() => void sendMonthlyNow()} loading={busy === "monthly-now"} loadingText="Sending…">
              Send me last month&apos;s now
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
