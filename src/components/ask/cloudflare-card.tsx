"use client";

import { CircleCheck, Cloud, ExternalLink, Lock } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { CLOUDFLARE_TOKENS_URL, connectCloudflare } from "@/components/integrations/hosting-client";
import type { ChatItem } from "@/types/chat";

type CloudflareItem = Extract<ChatItem, { type: "cloudflare_request" }>;

/** How to make the token: shared by the chat card and the Integrations page. */
export function CloudflareTokenSteps() {
  return (
    <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
      <li>
        Open{" "}
        <a href={CLOUDFLARE_TOKENS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
          Cloudflare → My Profile → API Tokens <ExternalLink aria-hidden="true" className="size-3" />
        </a>{" "}
        and press <strong>Create Token</strong>. Name it &ldquo;Baba&rdquo;.
      </li>
      <li>
        Under Policies, pick <strong>Edit Cloudflare Workers</strong>.
      </li>
      <li>
        Press <strong>Add new policy</strong> → <strong>Zone policy</strong>, keep <strong>All zones</strong>, open <strong>DNS &amp; Zones</strong> and tick{" "}
        <strong>Edit</strong> for <strong>DNS</strong> and for <strong>Zone</strong> (so Baba can connect your domain).
      </li>
      <li>Leave IP filtering empty, press Continue to summary, then Create token. Copy it and paste it below.</li>
    </ol>
  );
}

/** Secure box for a Cloudflare API token. It goes to Baba's server only, never into the chat or to the AI. */
export function CloudflareRequestCard({
  item,
  canManage,
  onUpdate,
  onSend,
  busy,
}: {
  item: CloudflareItem;
  canManage: boolean;
  conversationId: string;
  onUpdate: (patch: Partial<ChatItem>) => void;
  onSend: (text: string) => void;
  busy: boolean;
}) {
  const [token, setToken] = useState("");
  const [accountId, setAccountId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!token.trim()) {
      setError("Paste the token first.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await connectCloudflare(token, accountId);
      setToken("");
      onUpdate({ status: "saved", account: result.accountName } as Partial<ChatItem>);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect Cloudflare.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Connect Cloudflare" className="rounded-card border border-border bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/20 bg-accent/10 text-accent">
          <Cloud aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Connect Cloudflare</h3>
            <p className="text-xs text-muted">{item.reason || "So Baba can put your website on your Cloudflare account and connect your domain (each step needs your OK)."}</p>
          </div>
          {item.status === "saved" ? (
            <div className="space-y-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-success">
                <CircleCheck aria-hidden="true" className="size-4" /> Cloudflare connected
                {item.account ? <span className="font-normal text-muted">: {item.account}</span> : null}
              </p>
              <Button size="sm" disabled={busy} onClick={() => onSend("I've connected Cloudflare. Please continue.")}>
                Continue
              </Button>
            </div>
          ) : canManage ? (
            <form noValidate onSubmit={save} className="space-y-3">
              <CloudflareTokenSteps />
              {error && <Alert variant="error">{error}</Alert>}
              <PasswordInput
                id={`cloudflare-token-${item.id}`}
                label="Cloudflare API token"
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              <Input
                id={`cloudflare-account-${item.id}`}
                label="Account ID (optional)"
                hint="Only needed if Baba can't find your account: it's on your Cloudflare account home page."
                autoComplete="off"
                spellCheck={false}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              />
              <Button type="submit" size="sm" loading={saving} loadingText="Checking with Cloudflare…">
                Connect
              </Button>
              <p className="flex items-start gap-1.5 text-[11px] text-subtle">
                <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" /> The token is checked with Cloudflare, encrypted, and only used by Baba&rsquo;s server. It&rsquo;s never shown in the chat or sent to the AI.
                Baba deploys and changes domains only after you approve, and leaves your email records alone.
              </p>
            </form>
          ) : (
            <p className="text-sm text-muted">Only workspace owners and admins can connect Cloudflare. Ask one of them to continue.</p>
          )}
        </div>
      </div>
    </section>
  );
}
