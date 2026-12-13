"use client";

import { CircleAlert, CircleCheck, CircleMinus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";

type Result = { name: string; ok: boolean | null; detail: string; ms: number };
type Answer = { results: Result[]; summary: { ok: boolean; text: string } };

const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** System health: "Run self-test" — real checks of email, notifications, payments, publishing a website and more. */
export function SelfTest() {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    setAnswer(null);
    try {
      const response = await fetch("/api/admin/self-test", { method: "POST" });
      const data = (await response.json().catch(() => ({}))) as Partial<Answer> & { error?: string };
      if (!response.ok || !data.results || !data.summary) setError(data.error ?? `The server answered ${response.status}.`);
      else setAnswer({ results: data.results, summary: data.summary });
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-card border border-border bg-surface p-4">
      <p className="text-sm text-muted">
        Checks everything for real: sends you a test email and phone notification, publishes a tiny test website, opens it in the server&apos;s browser and sends one test message
        through its form (all deleted straight away), and asks Claude and Stripe if they answer. Takes about a minute.
      </p>
      <Button size="sm" onClick={run} disabled={busy}>
        {busy ? "Running… (about a minute)" : "Run self-test"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {answer && (
        <div className="space-y-2">
          <p role="status" className={answer.summary.ok ? "text-sm font-medium text-success" : "text-sm font-medium text-danger"}>
            {answer.summary.text}
          </p>
          <ul className="space-y-2">
            {answer.results.map((r) => (
              <li key={r.name} className="flex items-start gap-3">
                {r.ok === true ? (
                  <CircleCheck aria-label="Passed" className="mt-0.5 size-5 shrink-0 text-success" />
                ) : r.ok === false ? (
                  <CircleAlert aria-label="Failed" className="mt-0.5 size-5 shrink-0 text-danger" />
                ) : (
                  <CircleMinus aria-label="Not set up" className="mt-0.5 size-5 shrink-0 text-muted" />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {r.name} <span className="text-xs font-normal text-muted">· {seconds(r.ms)}</span>
                  </p>
                  <p className="break-words text-xs text-muted">{r.detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
