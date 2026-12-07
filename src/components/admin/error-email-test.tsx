"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

type Status = { on: boolean; emailConfigured: boolean; recipients: string[]; fromSetting: boolean };

/** Letters only: numbers are ignored when grouping repeats, so letters make each test a new error. */
function testCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => String.fromCharCode(65 + (b % 26))).join("");
}

/** System health: shows where error emails go, with buttons that cause a test server error and a test browser error. */
export function ErrorEmailTest({ status }: { status: Status }) {
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [busy, setBusy] = useState(false);

  const problem = !status.emailConfigured
    ? "Email isn't set up on the server (GMAIL_USER and GMAIL_APP_PASSWORD), so error emails can't be sent."
    : !status.recipients.length
      ? "No address to send to. Add ERROR_ALERT_EMAIL to the server settings."
      : !status.on
        ? "Error emails are off here: they're only sent from the live app (or with ERROR_ALERTS=on). The buttons still work, but no email will come."
        : null;
  const sent = (code: string) =>
    `Sent test ${code}. The email should arrive within a minute or two at ${status.recipients.join(", ")} (check spam the first time).`;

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
        {status.recipients.length ? (
          <>
            Error reports go to <span className="font-medium text-foreground">{status.recipients.join(", ")}</span>
            {status.fromSetting ? "" : " (the Gmail account Baba sends from; set ERROR_ALERT_EMAIL to change it)"}.
          </>
        ) : (
          "No address is set for error reports."
        )}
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
