"use client";

import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { fieldLabelClasses, inputClasses, selectClasses, textareaClasses } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";

type Notice = { id: string; title: string; body: string; level: "info" | "degraded" | "outage" | "maintenance"; startedAt: string; resolvedAt: string | null };
type State = { ready: boolean; notices: Notice[] };

const LEVELS = [
  { value: "info", label: "Info (no change to the status)" },
  { value: "degraded", label: "Slower than usual" },
  { value: "outage", label: "Not working" },
  { value: "maintenance", label: "Planned maintenance" },
];

/** System health → Status page: post a notice on the public /status page, and mark it resolved. */
export function StatusNotices() {
  const [state, setState] = useState<State | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [level, setLevel] = useState("degraded");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const ids = useId();

  useEffect(() => {
    let live = true;
    fetch("/api/admin/status-notices")
      .then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) }))
      .then(({ ok, data }) => {
        if (!live) return;
        if (ok) setState(data as State);
        else setMessage({ ok: false, text: data.error ?? "Couldn't load the notices." });
      })
      .catch(() => live && setMessage({ ok: false, text: "Couldn't reach the server." }));
    return () => {
      live = false;
    };
  }, []);

  async function send(method: "POST" | "PATCH" | "DELETE", payload: object, key: string, done: string) {
    if (method === "DELETE" && !window.confirm("Delete this notice? It disappears from the status page.")) return;
    setBusy(key);
    setMessage(null);
    try {
      const response = await fetch("/api/admin/status-notices", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
      setState(data as State);
      setMessage({ ok: true, text: done });
      if (method === "POST") {
        setTitle("");
        setBody("");
      }
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "That didn't work." });
    } finally {
      setBusy(null);
    }
  }

  const open = state?.notices.filter((n) => !n.resolvedAt) ?? [];
  const resolved = state?.notices.filter((n) => n.resolvedAt).slice(0, 5) ?? [];

  return (
    <div className="space-y-4 rounded-card border border-border bg-surface p-4">
      <p className="text-sm text-muted">
        Anyone can see <a href="/status" target="_blank" rel="noopener" className="text-primary underline">the status page</a> without signing in. It checks the database and AI work every 5 minutes by itself; post a notice to tell people what&apos;s going on.
      </p>
      {state && !state.ready && <p className="text-sm text-warning">Run the database update 20270123090000_status_page.sql to post notices and keep the 30-day history.</p>}
      {open.length > 0 && (
        <ul className="space-y-2">
          {open.map((n) => (
            <li key={n.id} className="flex flex-wrap items-start justify-between gap-2 rounded-control border border-border p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{n.title}</p>
                <p className="text-xs text-muted">
                  {LEVELS.find((l) => l.value === n.level)?.label} · since <LocalTime iso={n.startedAt} />
                </p>
              </div>
              <span className="flex gap-2">
                <Button size="sm" variant="secondary" loading={busy === `resolve-${n.id}`} disabled={busy !== null} onClick={() => send("PATCH", { id: n.id, resolved: true }, `resolve-${n.id}`, "Marked resolved.")}>
                  Resolved
                </Button>
                <Button size="sm" variant="ghost" loading={busy === `delete-${n.id}`} disabled={busy !== null} onClick={() => send("DELETE", { id: n.id }, `delete-${n.id}`, "Deleted.")}>
                  Delete
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-2">
        <div>
          <label htmlFor={`${ids}-title`} className={fieldLabelClasses}>
            New notice
          </label>
          <input id={`${ids}-title`} className={`${inputClasses} mt-1`} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. AI replies are slow; we're on it" />
        </div>
        <div>
          <label htmlFor={`${ids}-body`} className={fieldLabelClasses}>
            Details (optional)
          </label>
          <textarea id={`${ids}-body`} className={`${textareaClasses} mt-1`} rows={3} value={body} maxLength={2000} onChange={(e) => setBody(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label htmlFor={`${ids}-level`} className={fieldLabelClasses}>
              Level
            </label>
            <select id={`${ids}-level`} className={`${selectClasses} mt-1`} value={level} onChange={(e) => setLevel(e.target.value)}>
              {LEVELS.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
          <Button size="sm" loading={busy === "post"} disabled={busy !== null || !title.trim() || state?.ready === false} onClick={() => send("POST", { title, body, level }, "post", "Posted on the status page.")}>
            Post notice
          </Button>
        </div>
      </div>
      {resolved.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted">Recently resolved ({resolved.length})</summary>
          <ul className="mt-2 space-y-1">
            {resolved.map((n) => (
              <li key={n.id} className="text-xs text-muted">
                {n.title} · resolved <LocalTime iso={n.resolvedAt!} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "text-success" : "text-danger"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
