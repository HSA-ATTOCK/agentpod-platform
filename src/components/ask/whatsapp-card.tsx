"use client";

import { CircleCheck, MessageCircle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { WhatsAppConnectForm, WhatsAppWebhookSteps, type WhatsAppConnected } from "@/components/integrations/whatsapp-form";
import type { ChatItem } from "@/types/chat";

type WhatsAppItem = Extract<ChatItem, { type: "whatsapp_request" }>;

/** Secure box for the business's WhatsApp number. The token and app secret go to Baba's server only, never into the chat or to the AI. */
export function WhatsAppRequestCard({
  item,
  canManage,
  onUpdate,
  onSend,
  busy,
}: {
  item: WhatsAppItem;
  canManage: boolean;
  conversationId: string;
  onUpdate: (patch: Partial<ChatItem>) => void;
  onSend: (text: string) => void;
  busy: boolean;
}) {
  // The webhook details are only kept on this screen (the Integrations page shows them again)
  const [connected, setConnected] = useState<WhatsAppConnected | null>(null);

  return (
    <section aria-label="Connect WhatsApp" className="rounded-card border border-border bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/20 bg-accent/10 text-accent">
          <MessageCircle aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Connect WhatsApp</h3>
            <p className="text-xs text-muted">{item.reason || "So Baba can read your customers' WhatsApp messages and send replies you approve."}</p>
          </div>
          {item.status === "saved" ? (
            <div className="space-y-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-success">
                <CircleCheck aria-hidden="true" className="size-4" /> WhatsApp connected
                {item.number ? <span className="font-normal text-muted">: {item.number}</span> : null}
              </p>
              {connected ? (
                <WhatsAppWebhookSteps webhookUrl={connected.webhookUrl} verifyToken={connected.verifyToken} verified={connected.verified} />
              ) : (
                <p className="text-xs text-muted">The webhook address and verify token for Meta are on the Integrations page, under WhatsApp.</p>
              )}
              <Button size="sm" disabled={busy} onClick={() => onSend("I've connected WhatsApp. Please continue.")}>
                Continue
              </Button>
            </div>
          ) : canManage ? (
            <WhatsAppConnectForm
              idPrefix={`whatsapp-${item.id}`}
              onConnected={(result) => {
                setConnected(result);
                onUpdate({ status: "saved", number: result.name ? `${result.name} (${result.number})` : result.number } as Partial<ChatItem>);
              }}
            />
          ) : (
            <p className="text-sm text-muted">Only workspace owners and admins can connect WhatsApp. Ask one of them to continue.</p>
          )}
        </div>
      </div>
    </section>
  );
}
