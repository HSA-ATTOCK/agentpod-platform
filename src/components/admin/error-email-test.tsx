"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

type Status = { on: boolean; sentry: boolean };

/** Letters only: numbers are ignored when grouping repeats, so letters make each test a new error. */
function testCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => String.fromCharCode(65 + (b % 26))).join("");
}

/** System health: errors are listed in Admin → Errors (never emailed), with buttons that cause a test server error and a test browser error. */
export function ErrorEmailTest({ status }: { status: Status }) {
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [busy, setBusy] = useState(false);

  const problem = !status.on
    ? "Errors aren't recorded here: only the live app records them (or set ERROR_ALERTS=on). The buttons still work, but the test won't show up."
    : null;
  const sent = (code: string) => `Sent test ${code}. It should show up in Admin → Errors within a few seconds.`;

  async function serverTest() {
    setBusy(true);
    setMessage(null);
    const code = testCode();
    try {
      const response = await fetch("/api/admin/test-error", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
      // A 500 is the expected answer: the server threw the test error on purpose
      if (response.status === 500) setMessage({ text: sent(code), tone: "ok" });
      else setMessage({ text: `Unexpected answer from the server (${response.status}). Only platform admins can send a test.`, tone: "bad" });
    } catch {
      setMessage({ text: "Couldn't reach the server. Check your connection and try again.", tone: "bad" });
    } finally {
      setBusy(false);
    }
  }

  function browserTest() {
    const code = testCode();
    // Thrown outside React, like a real bug in a page: the browser error listener sends it
    setTimeout(() => {
      throw new Error(`Test browser error ${code} (sent from Admin → System health, nothing is broken)`);
    }, 0);
    setMessage({ text: sent(code), tone: "ok" });
  }

  return (
    <div className="space-y-3 rounded-card border border-border bg-surface p-4">
      <p className="text-sm text-muted">
        Errors are listed in{" "}
        <Link href="/admin/errors" className="font-medium text-foreground underline underline-offset-2">
          Admin → Errors
        </Link>
        , grouped by kind with how often each happened. They aren&apos;t emailed.{status.sentry ? " They also go to Sentry." : ""}
      </p>
      {problem && <p className="text-sm text-warning">{problem}</p>}
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" size="sm" onClick={serverTest} disabled={busy}>
          {busy ? "Sending…" : "Send a test server error"}
        </Button>
        <Button variant="secondary" size="sm" onClick={browserTest}>
          Send a test browser error
        </Button>
      </div>
      {message && (
        <p role="status" className={message.tone === "ok" ? "text-sm text-success" : "text-sm text-danger"}>
          {message.text}
        </p>
      )}
    </div>
  );
}
