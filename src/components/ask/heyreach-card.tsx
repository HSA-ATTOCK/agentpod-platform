"use client";

import { CircleCheck, ExternalLink, Lock, Send } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { connectHeyReach, connectHeyReachOrg, HEYREACH_APP_URL } from "@/components/integrations/hosting-client";
import type { ChatItem } from "@/types/chat";
import { HeyReachLinkedInCard } from "./heyreach-linkedin-card";

type HeyReachItem = Extract<ChatItem, { type: "heyreach_request" }>;

/**
 * Secure box for a HeyReach API key (or, with item.org, the organisation key). It goes to Baba's server
 * only, never into the chat or to the AI.
 */
export function HeyReachRequestCard(props: {
  item: HeyReachItem;
  canManage: boolean;
  conversationId: string;
  onUpdate: (patch: Partial<ChatItem>) => void;
  onSend: (text: string) => void;
  busy: boolean;
}) {
  // A LinkedIn sender's login, code or own proxy: its own secure form
  if (props.item.linkedin) return <HeyReachLinkedInCard {...props} linkedin={props.item.linkedin} />;
  return <HeyReachKeyCard {...props} />;
}

function HeyReachKeyCard({
  item,
  canManage,
  onUpdate,
  onSend,
  busy,
}: {
  item: HeyReachItem;
  canManage: boolean;
  conversationId: string;
  onUpdate: (patch: Partial<ChatItem>) => void;
  onSend: (text: string) => void;
  busy: boolean;
}) {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const org = item.org === true;
  const title = org ? "Connect your HeyReach organisation" : "Connect HeyReach";

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!key.trim()) {
      setError("Paste the API key first.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const names = org ? (await connectHeyReachOrg(key)).workspaces : (await connectHeyReach(key)).accounts;
      setKey("");
      onUpdate({ status: "saved", accounts: names.slice(0, 20) } as Partial<ChatItem>);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect HeyReach.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label={title} className="rounded-card border border-border bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/20 bg-accent/10 text-accent">
          <Send aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">{title}</h3>
            <p className="text-xs text-muted">
              {item.reason ||
                (org
                  ? "So Baba can manage your HeyReach workspaces, users and LinkedIn senders across workspaces (every change needs your OK)."
                  : "So Baba can run your LinkedIn outreach in HeyReach (anything it sends or changes needs your OK).")}
            </p>
          </div>
          {item.status === "saved" ? (
            <div className="space-y-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-success">
                <CircleCheck aria-hidden="true" className="size-4" /> {org ? "HeyReach organisation connected" : "HeyReach connected"}
                {item.accounts?.length ? <span className="font-normal text-muted">: {item.accounts.join(", ")}</span> : null}
              </p>
              <Button size="sm" disabled={busy} onClick={() => onSend(org ? "I've connected the HeyReach organisation key. Please continue." : "I've connected HeyReach. Please continue.")}>
                Continue
              </Button>
            </div>
          ) : canManage ? (
            <form noValidate onSubmit={save} className="space-y-3">
              <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
                <li>
                  Open{" "}
                  <a href={HEYREACH_APP_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
                    HeyReach <ExternalLink aria-hidden="true" className="size-3" />
                  </a>{" "}
                  and sign in.
                </li>
                {org ? (
                  <li>
                    As an organisation admin, open your organisation (agency) settings and create the organisation API key. It&rsquo;s a different key from a workspace&rsquo;s Public API key.
                  </li>
                ) : (
                  <li>Go to Settings → Integrations → Public API and create (or copy) an API key.</li>
                )}
                <li>Paste it below.</li>
              </ol>
              {error && <Alert variant="error">{error}</Alert>}
              <PasswordInput id={`heyreach-key-${item.id}`} label={org ? "HeyReach organisation API key" : "HeyReach API key"} autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
              <Button type="submit" size="sm" loading={saving} loadingText="Checking with HeyReach…">
                Connect
              </Button>
              <p className="flex items-start gap-1.5 text-[11px] text-subtle">
                <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" /> The key is checked with HeyReach, encrypted, and only used by Baba&rsquo;s server. It&rsquo;s never shown in the chat or sent to the AI. Baba
                reads freely, but asks you before every message, campaign or lead change.
              </p>
            </form>
          ) : (
            <p className="text-sm text-muted">Only workspace owners and admins can connect {org ? "HeyReach's organisation key" : "HeyReach"}. Ask one of them to continue.</p>
          )}
        </div>
      </div>
    </section>
  );
}
