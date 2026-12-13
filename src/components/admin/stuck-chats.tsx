"use client";

import { CircleAlert, CircleCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import { formatCents } from "@/lib/format";
import type { ChatCheck } from "@/lib/platform/stuck-chats";

async function askServer<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, init).catch(() => null);
  if (!response) throw new Error("Couldn't reach the server. Check your connection and try again.");
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
  return data;
}

const TASK_LABEL: Record<string, string> = { running: "working", needs_approval: "waiting for an OK", paused: "paused", succeeded: "done", failed: "failed" };

/** One chat's two sides: what Baba's database says and what Claude says. */
function Sides({ check }: { check: ChatCheck }) {
  const s = check.session;
  const claude =
    s === null
      ? check.sessionError
        ? "couldn't be asked"
        : "no session"
      : s === "missing"
        ? "session not found"
        : `${s.status}${s.capCents !== null ? `, spent ${formatCents(s.spentCents ?? 0)} of a ${formatCents(s.capCents)} cap` : ", no cap"}`;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
      <dt className="text-subtle">Baba</dt>
      <dd className="text-muted">
        {check.paused ? "paused at the cap" : "not paused"} · last task {check.taskStatus ? TASK_LABEL[check.taskStatus] ?? check.taskStatus : "none"} ·{" "}
        {check.followed ? "a server is following it" : "no server following it"}
      </dd>
      <dt className="text-subtle">Claude</dt>
      <dd className="text-muted">{claude}</dd>
      {s && s !== "missing" && s.lastEvent && (
        <>
          <dt className="text-subtle">Last event</dt>
          <dd className="text-muted">
            <code>{s.lastEvent.type}</code>
            {s.lastEvent.at && (
              <>
                {" "}
                · <LocalTime iso={s.lastEvent.at} />
              </>
            )}
          </dd>
        </>
      )}
    </dl>
  );
}

function FixButton({ check, onFixed }: { check: ChatCheck; onFixed: (note: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!check.diagnosis.fix) return null;
  async function fix() {
    setBusy(true);
    setError(null);
    try {
      const result = await askServer<{ note: string }>("/api/admin/stuck-chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: check.conversationId }),
      });
      onFixed(result.note);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't fix it.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1">
      <Button size="sm" variant={check.diagnosis.fix === "fail" ? "secondary" : "primary"} onClick={fix} loading={busy} loadingText="Fixing…">
        {check.diagnosis.fix === "fail" ? "Mark as failed" : "Fix: catch up with Claude"}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** Admin → System health → Stuck chats: checks every chat that looks active with Claude, with a Fix button for each stuck one. */
export function StuckChats() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ checked: number; stuck: ChatCheck[] } | null>(null);
  const [fixed, setFixed] = useState<Record<string, string>>({});

  async function run() {
    setBusy(true);
    setError(null);
    setFixed({});
    try {
      setResult(await askServer<{ checked: number; stuck: ChatCheck[] }>("/api/admin/stuck-chats"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The check stopped.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-card border border-border bg-surface p-4">
      <p className="text-sm text-muted">
        Finds chats where Baba and Claude disagree: shown as paused or working while Claude has moved on, or working with no Baba server following it. Checks the chats
        that look active from the last 30 days (up to 60), asking Claude about each one.
      </p>
      <Button size="sm" onClick={run} loading={busy} loadingText="Checking…">
        {result ? "Check again" : "Check for stuck chats"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {result && (
        <p role="status" className={result.stuck.length ? "text-sm font-medium text-warning" : "text-sm font-medium text-success"}>
          {result.stuck.length
            ? `${result.stuck.length} stuck of ${result.checked} checked.`
            : `No stuck chats (${result.checked} checked).`}
        </p>
      )}
      {result && result.stuck.length > 0 && (
        <ul className="divide-y divide-border">
          {result.stuck.map((check) => (
            <li key={check.conversationId} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium text-foreground">
                  <Link href={`${routes.admin}/workspaces/${check.workspaceId}/chats/${check.conversationId}`} className="hover:underline">
                    {check.title || "Untitled chat"}
                  </Link>{" "}
                  <span className="text-xs font-normal text-subtle">
                    · {check.workspaceName ?? "a workspace"} · last change <LocalTime iso={check.updatedAt} />
                  </span>
                </p>
                <p className="flex items-start gap-1.5 text-xs text-warning">
                  <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
                  {check.diagnosis.summary}
                </p>
                <Sides check={check} />
              </div>
              <div className="shrink-0">
                {fixed[check.conversationId] ? (
                  <p className="flex items-center gap-1.5 text-xs text-success">
                    <CircleCheck aria-hidden="true" className="size-3.5" />
                    {fixed[check.conversationId]}
                  </p>
                ) : (
                  <FixButton check={check} onFixed={(note) => setFixed((f) => ({ ...f, [check.conversationId]: note }))} />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The admin chat view's "Check with Claude": this chat's state on both sides, with Fix when they disagree. */
export function ChatSessionCheck({ conversationId }: { conversationId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<ChatCheck | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      setCheck((await askServer<{ check: ChatCheck }>(`/api/admin/stuck-chats?conversationId=${encodeURIComponent(conversationId)}`)).check);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The check stopped.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-card border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">Compare what Baba shows for this chat with what Claude says about its session.</p>
        <Button size="sm" variant="secondary" onClick={run} loading={busy} loadingText="Checking…">
          {check ? "Check again" : "Check with Claude"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {check && (
        <div className="space-y-2" role="status">
          <p className={check.diagnosis.stuck ? "flex items-start gap-1.5 text-sm font-medium text-warning" : "flex items-start gap-1.5 text-sm font-medium text-success"}>
            {check.diagnosis.stuck ? <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />}
            {check.diagnosis.stuck ? `Stuck: ${check.diagnosis.summary}` : check.diagnosis.summary}
          </p>
          <Sides check={check} />
          {note ? <p className="text-xs text-success">{note}</p> : check.diagnosis.stuck && <FixButton check={check} onFixed={setNote} />}
        </div>
      )}
    </div>
  );
}
