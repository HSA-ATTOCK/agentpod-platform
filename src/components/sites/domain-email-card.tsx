"use client";

import { Check, CircleAlert, CircleCheck, Copy, Mail, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldLabelClasses, inputClasses } from "@/components/ui/input";
import type { EmailRecordsResult } from "@/lib/domains/email-records";

type Result = EmailRecordsResult & { domain: string };

const ICON = { ok: CircleCheck, warn: TriangleAlert, bad: CircleAlert } as const;
const TONE = { ok: "text-success", warn: "text-warning", bad: "text-danger" } as const;
const WORD = { ok: "OK", warn: "Needs a look", bad: "Problem" } as const;

function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={`Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 2000);
        } catch {
          /* the value stays visible to select by hand */
        }
      }}
    >
      {done ? <Check aria-hidden="true" className="size-3.5" /> : <Copy aria-hidden="true" className="size-3.5" />}
    </Button>
  );
}

/**
 * The website page's "Email on your domain" card: checks the domain's SPF, DKIM and DMARC records
 * (so emails from it reach inboxes) and shows the exact records to add, each with a copy button.
 */
export function DomainEmailCard({ domain: initial }: { domain: string | null }) {
  const id = useId();
  const [domain, setDomain] = useState(initial ?? "");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function check(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/domains/email-check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ domain }) });
      const data = (await response.json().catch(() => ({}))) as Partial<Result> & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "The check didn't work. Please try again.");
      setResult(data as Result);
    } catch (e) {
      setResult(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card id="domain-email" className="scroll-mt-20 p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Mail aria-hidden="true" className="size-4" /> Email on your domain
      </h2>
      <p className="mt-1 text-xs text-muted">Check the records that keep emails from your domain out of spam (SPF, DKIM and DMARC). Baba only reads public DNS.</p>
      <form onSubmit={check} className="mt-3 flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <label htmlFor={`${id}-domain`} className={fieldLabelClasses}>
            Domain
          </label>
          <input id={`${id}-domain`} required className={`${inputClasses} mt-1`} value={domain} placeholder="e.g. annsbakery.co.uk" onChange={(e) => setDomain(e.target.value)} />
        </div>
        <Button type="submit" size="sm" loading={busy}>
          Check
        </Button>
      </form>

      {result && (
        <div className="mt-4">
          <p className="text-xs text-muted">
            {result.domain}
            {result.provider ? ` · email by ${result.provider}` : ""}
          </p>
          <ul className="mt-2 space-y-2">
            {result.checks.map((c) => {
              const Icon = ICON[c.status];
              return (
                <li key={c.name} className="rounded-lg border border-border p-3 text-sm">
                  <p className="flex items-center gap-1.5 font-semibold text-foreground">
                    <Icon aria-hidden="true" className={`size-4 ${TONE[c.status]}`} /> {c.name}: <span className={TONE[c.status]}>{WORD[c.status]}</span>
                  </p>
                  <p className="mt-1 text-muted">{c.summary}</p>
                  {c.fix && (
                    <div className="mt-2 rounded-md bg-surface-hover p-2 text-xs">
                      <p className="text-muted">{c.fix.replaces ? "Replace the existing record with:" : "Add this record:"}</p>
                      <dl className="mt-1 grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1">
                        <dt className="text-subtle">Type</dt>
                        <dd className="font-mono text-foreground">{c.fix.type}</dd>
                        <span />
                        <dt className="text-subtle">Name</dt>
                        <dd className="font-mono text-foreground">{c.fix.name}</dd>
                        <CopyButton value={c.fix.name} label={`${c.name} record name`} />
                        <dt className="text-subtle">Value</dt>
                        <dd className="font-mono break-all text-foreground">{c.fix.value}</dd>
                        <CopyButton value={c.fix.value} label={`${c.name} record value`} />
                      </dl>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {result.checks.some((c) => c.status !== "ok") && (
            <p className="mt-3 text-xs text-subtle">
              Add these where your domain&apos;s DNS is managed (often where you bought the domain, or Cloudflare or Hostinger). &quot;@&quot; means the domain itself. Changes can take a few hours; then check again. Or ask Baba to
              walk you through it.
            </p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
    </Card>
  );
}
