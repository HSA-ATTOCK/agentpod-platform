"use client";

import { ExternalLink, Lock } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";

/**
 * Connecting the business's WhatsApp number (Meta's Cloud API), used by the chat card and the
 * Integrations page. The token and app secret go to Baba's server only, never into the chat or to the AI.
 */

export type WhatsAppConnected = { number: string; name: string; webhookUrl: string; verifyToken: string; verified: boolean };

async function call<T>(method: string, body?: unknown): Promise<T> {
  const response = await fetch("/api/integrations/whatsapp", {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Something went wrong. Please try again.");
  return data;
}

export const connectWhatsApp = (fields: { phoneNumberId: string; wabaId: string; token: string; appSecret: string }) => call<WhatsAppConnected>("POST", fields);
export const disconnectWhatsApp = () => call<{ ok: true }>("DELETE");

const META_APPS_URL = "https://developers.facebook.com/apps";
const SYSTEM_USERS_URL = "https://business.facebook.com/settings/system-users";

const Link = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
    {children} <ExternalLink aria-hidden="true" className="size-3" />
  </a>
);

/** The four things to copy from Meta, with a short guide. */
export function WhatsAppConnectForm({ idPrefix, onConnected, submitLabel = "Connect WhatsApp", onCancel }: { idPrefix: string; onConnected: (result: WhatsAppConnected) => void; submitLabel?: string; onCancel?: () => void }) {
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [wabaId, setWabaId] = useState("");
  const [token, setToken] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!phoneNumberId.trim() || !wabaId.trim() || !token.trim() || !appSecret.trim()) {
      setError("Fill in all four boxes first.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await connectWhatsApp({ phoneNumberId, wabaId, token, appSecret });
      setToken("");
      setAppSecret("");
      onConnected(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect WhatsApp.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form noValidate onSubmit={save} className="space-y-3">
      <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-muted">
        <li>
          In <Link href={META_APPS_URL}>Meta for Developers</Link>, open your app (or create one of type &ldquo;Business&rdquo;) and add the WhatsApp product.
        </li>
        <li>
          In <strong>WhatsApp → API Setup</strong>, add and verify your business number. Copy its <strong>Phone number ID</strong> and the <strong>WhatsApp Business Account ID</strong>.
        </li>
        <li>
          In <Link href={SYSTEM_USERS_URL}>Business Settings → System users</Link>, add a system user (Admin), assign it your app and your WhatsApp account, then <strong>Generate new token</strong> for your app with expiry
          &ldquo;Never&rdquo; and the permissions <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>.
        </li>
        <li>
          In your app, open <strong>App settings → Basic</strong> and copy the <strong>App secret</strong> (press Show).
        </li>
      </ol>
      {error && <Alert variant="error">{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input id={`${idPrefix}-phone-id`} label="Phone number ID" inputMode="numeric" autoComplete="off" spellCheck={false} value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value)} />
        <Input id={`${idPrefix}-waba-id`} label="WhatsApp Business Account ID" inputMode="numeric" autoComplete="off" spellCheck={false} value={wabaId} onChange={(e) => setWabaId(e.target.value)} />
      </div>
      <PasswordInput id={`${idPrefix}-token`} label="Permanent access token" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
      <PasswordInput id={`${idPrefix}-secret`} label="App secret" autoComplete="off" spellCheck={false} value={appSecret} onChange={(e) => setAppSecret(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={saving} loadingText="Checking with Meta…">
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      <p className="flex items-start gap-1.5 text-[11px] text-subtle">
        <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" /> Checked with Meta, encrypted, and only used by Baba&rsquo;s server. Never shown in the chat or sent to the AI. Baba sends a message only after you approve it.
      </p>
    </form>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-control border border-border bg-surface p-3">
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-subtle">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all text-xs text-foreground">{value}</code>
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Copy the ${label.toLowerCase()}`}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              // clipboard blocked: the value is shown to copy by hand
            }
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

/** The last step: Meta needs Baba's webhook address so customers' messages reach Baba. */
export function WhatsAppWebhookSteps({ webhookUrl, verifyToken, verified }: { webhookUrl: string; verifyToken: string; verified: boolean }) {
  return (
    <div className="space-y-2">
      <p className="text-xs leading-relaxed text-muted">
        {verified ? "Meta's webhook is set up. To change it, these are the details:" : "Last step, so customers' messages reach Baba:"} in your app open <strong>WhatsApp → Configuration → Webhook → Edit</strong>, paste these two,
        press <strong>Verify and save</strong>, then under <strong>Webhook fields</strong> subscribe to <strong>messages</strong>. If messages still don&rsquo;t arrive, check the app is switched to Live.
      </p>
      <CopyField label="Callback URL" value={webhookUrl} />
      <CopyField label="Verify token" value={verifyToken} />
    </div>
  );
}
