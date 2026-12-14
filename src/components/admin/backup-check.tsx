"use client";

import { CircleAlert, CircleCheck, CircleMinus } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { fieldLabelClasses, inputClasses } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";

type Result = { name: string; ok: boolean | null; detail: string; ms: number };
type Check = { results: Result[]; summary: { ok: boolean; text: string }; checkedAt: string };
type Overview = { lastCheck: Check | null; lastRestoreTest: { at: string; note: string | null } | null };

/** System health → Backups: "Check backups" (only reads) and "I tested a restore". */
export function BackupCheck() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/admin/backup-check")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { lastCheck: (Check & { checkedAt: string }) | null; lastRestoreTest: Overview["lastRestoreTest"] } | null) => {
        if (alive && data) setOverview({ lastCheck: data.lastCheck, lastRestoreTest: data.lastRestoreTest });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function post(body: object) {
    const response = await fetch("/api/admin/backup-check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
    if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
    return data;
  }

  async function run() {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const data = (await post({})) as unknown as Check;
      setOverview((o) => ({ lastRestoreTest: o?.lastRestoreTest ?? null, lastCheck: data }));
    } catch (e) {
      setError(e instanceof Error && e.message !== "Failed to fetch" ? e.message : "Couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function restoreTested() {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const data = (await post({ restoreTest: true, note })) as { recordedAt: string };
      setOverview((o) => ({ lastCheck: o?.lastCheck ?? null, lastRestoreTest: { at: data.recordedAt, note: note.trim() || null } }));
      setNote("");
      setSaved("Noted. Run the check again to see it counted.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save it.");
    } finally {
      setBusy(false);
    }
  }

  const check = overview?.lastCheck;
  return (
    <div className="space-y-4 rounded-card border border-border bg-surface p-4">
      <p className="text-sm text-muted">
        Checks that Supabase has a recent backup, that no table has much less data than last time, that the encryption key still opens saved connections, and that website
        files keep their old versions. It only reads; nothing is changed.
      </p>
      <Button size="sm" onClick={run} disabled={busy}>
        {busy ? "Checking…" : "Check backups"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {check && (
        <div className="space-y-2" data-testid="backup-results">
          <p role="status" className={check.summary.ok ? "text-sm font-medium text-success" : "text-sm font-medium text-danger"}>
            {check.summary.text} <span className="text-xs font-normal text-muted">· checked <LocalTime iso={check.checkedAt} /></span>
          </p>
          <ul className="space-y-2">
            {check.results.map((r) => (
              <li key={r.name} className="flex items-start gap-3">
                {r.ok === true ? (
                  <CircleCheck aria-label="Passed" className="mt-0.5 size-5 shrink-0 text-success" />
                ) : r.ok === false ? (
                  <CircleAlert aria-label="Failed" className="mt-0.5 size-5 shrink-0 text-danger" />
                ) : (
                  <CircleMinus aria-label="Not set up" className="mt-0.5 size-5 shrink-0 text-muted" />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{r.name}</p>
                  <p className="break-words text-xs text-muted">{r.detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="space-y-2 border-t border-border pt-4">
        <p className="text-sm text-muted">
          Every 3 months, restore a backup into a scratch Supabase project (docs/BACKUP_AND_RECOVERY.md) and note it here.{" "}
          {overview?.lastRestoreTest ? (
            <>
              Last noted <LocalTime iso={overview.lastRestoreTest.at} />
              {overview.lastRestoreTest.note ? `: ${overview.lastRestoreTest.note}` : "."}
            </>
          ) : (
            "Not noted yet."
          )}
        </p>
        <label className={fieldLabelClasses} htmlFor="restore-note">
          Note (optional, e.g. how long it took)
        </label>
        <input id="restore-note" className={inputClasses} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        <Button size="sm" variant="secondary" onClick={restoreTested} disabled={busy}>
          I tested a restore
        </Button>
        {saved && (
          <p role="status" className="text-sm text-success">
            {saved}
          </p>
        )}
      </div>
    </div>
  );
}
