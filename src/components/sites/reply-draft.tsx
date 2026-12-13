"use client";

import { Copy, Mail, PenLine } from "lucide-react";
import { useId, useState } from "react";
import { Button, buttonClasses } from "@/components/ui/button";
import { fieldLabelClasses, inputClasses, selectClassesFor, textareaClasses } from "@/components/ui/input";
import { mailtoLink, REPLY_TONES, type ReplyTone } from "@/lib/sites/reply-draft-core";

type Draft = { subject: string; body: string; to: string | null; costCents: number };

/** "Draft a reply" under one form message: Baba writes a reply; the owner edits and sends it. */
export function ReplyDraft({ siteId, submissionId }: { siteId: string; submissionId: string }) {
  const [tone, setTone] = useState<ReplyTone>("friendly");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const ids = useId();

  async function write() {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      const response = await fetch(`/api/sites/${siteId}/messages/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ submissionId, tone }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "The reply couldn't be drafted.");
      setDraft(data as Draft);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The reply couldn't be drafted.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(`Subject: ${draft.subject}\n\n${draft.body}`);
      setCopied(true);
    } catch {
      setError("Couldn't copy. Select the text and copy it yourself.");
    }
  }

  const toneSelect = (
    <div>
      <label htmlFor={`${ids}-tone`} className="sr-only">
        Tone
      </label>
      <select id={`${ids}-tone`} className={selectClassesFor({ size: "sm", width: "w-auto" })} value={tone} onChange={(e) => setTone(e.target.value as ReplyTone)}>
        {Object.entries(REPLY_TONES).map(([key, t]) => (
          <option key={key} value={key}>
            {t.label}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {toneSelect}
        <Button size="sm" variant="secondary" loading={busy} onClick={write}>
          <PenLine aria-hidden="true" className="size-3.5" /> {draft ? "Write it again" : "Draft a reply"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {draft && (
        <div className="space-y-2 rounded-control border border-border p-3" aria-live="polite">
          <div>
            <label htmlFor={`${ids}-subject`} className={fieldLabelClasses}>
              Subject
            </label>
            <input id={`${ids}-subject`} className={`${inputClasses} mt-1`} value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`${ids}-body`} className={fieldLabelClasses}>
              Reply
            </label>
            <textarea id={`${ids}-body`} rows={8} className={`${textareaClasses} mt-1`} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          </div>
          <p className="text-xs text-muted">Written by Baba: check it, fill in anything in [brackets], then send it from your own email. Baba doesn&apos;t send it.</p>
          <div className="flex flex-wrap gap-2">
            {draft.to && (
              <a href={mailtoLink(draft.to, draft.subject, draft.body)} className={buttonClasses({ size: "sm" })}>
                <Mail aria-hidden="true" className="size-3.5" /> Open in email app
              </a>
            )}
            <Button size="sm" variant="secondary" onClick={copy}>
              <Copy aria-hidden="true" className="size-3.5" /> {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          {!draft.to && <p className="text-xs text-muted">This message has no email address, so copy the reply and send it however they contacted you.</p>}
        </div>
      )}
    </div>
  );
}
