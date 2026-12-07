"use client";

import { CircleCheck, ExternalLink, Globe, Lock } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { connectHostinger, HOSTINGER_TOKENS_URL } from "@/components/integrations/hosting-client";
import type { ChatItem } from "@/types/chat";

type HostingerItem = Extract<ChatItem, { type: "hostinger_request" }>;

/** Secure box for a Hostinger API token. It goes to Baba's server only, never into the chat or to the AI. */
export function HostingerRequestCard({
  item,
  canManage,
  onUpdate,
  onSend,
  busy,
}: {
  item: HostingerItem;
  canManage: boolean;
  conversationId: string;
  onUpdate: (patch: Partial<ChatItem>) => void;
  onSend: (text: string) => void;
  busy: boolean;
}) {
  const [token, setToken] = useState("");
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
      const result = await connectHostinger(token);
      setToken("");
      onUpdate({ status: "saved", domains: result.domains.slice(0, 20) } as Partial<ChatItem>);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect Hostinger.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Connect Hostinger" className="rounded-card border border-border bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/20 bg-accent/10 text-accent">
          <Globe aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Connect Hostinger</h3>
            <p className="text-xs text-muted">{item.reason || "So Baba can set your domain's DNS for you (each change needs your OK)."}</p>
          </div>
          {item.status === "saved" ? (
            <div className="space-y-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-success">
                <CircleCheck aria-hidden="true" className="size-4" /> Hostinger connected
                {item.domains?.length ? <span className="font-normal text-muted">: {item.domains.join(", ")}</span> : null}
              </p>
              <Button size="sm" disabled={busy} onClick={() => onSend("I've connected Hostinger. Please continue.")}>
                Continue
              </Button>
            </div>
          ) : canManage ? (
            <form noValidate onSubmit={save} className="space-y-3">
              <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
                <li>
                  Open{" "}
                  <a href={HOSTINGER_TOKENS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
                    hPanel → Account → API <ExternalLink aria-hidden="true" className="size-3" />
                  </a>{" "}
                  (sign in to Hostinger first).
                </li>
                <li>Create a new token. Give it a name like &ldquo;Baba&rdquo; and an expiry you&rsquo;re happy with.</li>
                <li>Copy the token and paste it below.</li>
              </ol>
              {error && <Alert variant="error">{error}</Alert>}
              <PasswordInput
                id={`hostinger-token-${item.id}`}
                label="Hostinger API token"
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              <Button type="submit" size="sm" loading={saving} loadingText="Checking with Hostinger…">
                Connect
              </Button>
              <p className="flex items-start gap-1.5 text-[11px] text-subtle">
                <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" /> The token is checked with Hostinger, encrypted, and only used by Baba&rsquo;s server. It&rsquo;s never shown in the chat or sent to the AI. Baba
                changes DNS only after you approve, and leaves your email records alone.
              </p>
            </form>
          ) : (
            <p className="text-sm text-muted">Only workspace owners and admins can connect Hostinger. Ask one of them to continue.</p>
          )}
        </div>
      </div>
    </section>
  );
}
