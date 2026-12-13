"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

type Setting = { enabled: boolean; lastSentOn: string | null; ready: boolean };

/** System health: turn your Monday admin report on or off, or get one now. */
export function WeeklyReport() {
  const [setting, setSetting] = useState<Setting | null>(null);
  const [busy, setBusy] = useState<"save" | "send" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/admin/weekly-report")
      .then((r) => r.json())
      .then((data: Setting & { error?: string }) => {
        if (!live) return;
        if (data.error) setMessage({ ok: false, text: data.error });
        else setSetting(data);
      })
      .catch(() => live && setMessage({ ok: false, text: "Couldn't reach the server." }));
    return () => {
      live = false;
    };
  }, []);

  async function post(body: object, kind: "save" | "send") {
    setBusy(kind);
    setMessage(null);
    try {
      const response = await fetch("/api/admin/weekly-report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await response.json().catch(() => ({}))) as Partial<Setting> & { error?: string; sent?: boolean };
      if (!response.ok) setMessage({ ok: false, text: data.error ?? `The server answered ${response.status}.` });
      else if (kind === "send") setMessage({ ok: true, text: "Sent. Check your inbox in a minute." });
      else if (typeof data.enabled === "boolean") {
        setSetting({ enabled: data.enabled, lastSentOn: data.lastSentOn ?? null, ready: data.ready ?? true });
        setMessage({ ok: true, text: data.enabled ? "On: you'll get it every Monday morning." : "Off: you won't get it." });
      }
    } catch {
      setMessage({ ok: false, text: "Couldn't reach the server. Check your connection and try again." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3 rounded-card border border-border bg-surface p-4">
      <div className="flex items-start justify-between gap-4">
        <p className="text-sm text-muted">
          One email every Monday at 08:00 (your time zone) with last week&apos;s errors, stuck chats, AI spending and new people, each with a link to the right Admin page.
          {setting?.lastSentOn ? ` Last sent for the week of ${setting.lastSentOn}.` : ""}
        </p>
        <Switch
          checked={setting?.enabled ?? true}
          label="Weekly admin report"
          disabled={!setting || busy !== null || !setting.ready}
          onChange={(enabled) => post({ enabled }, "save")}
        />
      </div>
      {setting && !setting.ready && (
        <p className="text-sm text-warning">Run the database update 20270120090000_admin_weekly_reports.sql to turn it on (it&apos;s listed above when missing).</p>
      )}
      <Button size="sm" variant="secondary" onClick={() => post({ action: "send" }, "send")} disabled={busy !== null}>
        {busy === "send" ? "Sending…" : "Send me this week's report now"}
      </Button>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-sm text-success" : "text-sm text-danger"}>
          {message.text}
        </p>
      )}
    </div>
  );
}
