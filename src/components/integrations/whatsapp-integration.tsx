"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { BrandLogo } from "./brand-logo";
import { WhatsAppConnectForm, WhatsAppWebhookSteps, disconnectWhatsApp } from "./whatsapp-form";

export type WhatsAppSummary = { number: string; name: string; webhookUrl: string; verifyToken: string; verified: boolean; connectedAt: string | null } | null;

/** The "Customer messaging" section of the Integrations page. */
export function WhatsAppSection(props: { connection: WhatsAppSummary; canManage: boolean; available: boolean }) {
  return (
    <section className="space-y-3" aria-labelledby="messaging-heading">
      <div>
        <h2 id="messaging-heading" className="text-base font-semibold text-foreground">
          Customer messaging
        </h2>
        <p className="text-sm text-muted">Connect your WhatsApp Business number. Or just ask Baba &ldquo;connect WhatsApp&rdquo;.</p>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <WhatsAppIntegration {...props} />
      </div>
    </section>
  );
}

/** WhatsApp Business on the Integrations page: connect the number, then give Meta Baba's webhook address. */
export function WhatsAppIntegration({ connection, canManage, available }: { connection: WhatsAppSummary; canManage: boolean; available: boolean }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  async function disconnect() {
    if (!window.confirm("Disconnect WhatsApp? Baba stops reading and sending messages. Your number and chats in WhatsApp stay as they are.")) return;
    setBusy(true);
    try {
      await disconnectWhatsApp();
      showToast("WhatsApp disconnected.");
      router.refresh();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't disconnect.");
    } finally {
      setBusy(false);
    }
  }

  const showForm = canManage && available && (!connection || editing);

  return (
    <Card className="flex flex-col gap-3 p-4">
      {toast}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-3">
          <BrandLogo brand="whatsapp" name="WhatsApp" size="sm" />
          <div>
            <p className="font-medium text-foreground">WhatsApp Business</p>
            <p className="text-xs text-muted">Baba reads your customers&rsquo; messages and drafts replies. Nothing is sent without your approval.</p>
          </div>
        </div>
        {connection ? <Badge tone={connection.verified ? "success" : "warning"}>{connection.verified ? "Connected" : "Webhook needed"}</Badge> : <Badge>Not connected</Badge>}
      </div>
      {connection && (
        <p className="text-sm text-foreground">
          {connection.name ? `${connection.name} · ` : ""}
          {connection.number}
          {connection.connectedAt ? ` · connected ${new Date(connection.connectedAt).toLocaleDateString()}` : ""}
        </p>
      )}
      {connection && canManage && !editing && <WhatsAppWebhookSteps webhookUrl={connection.webhookUrl} verifyToken={connection.verifyToken} verified={connection.verified} />}
      {showForm ? (
        <WhatsAppConnectForm
          idPrefix="whatsapp-settings"
          submitLabel={connection ? "Save new details" : "Connect WhatsApp"}
          onCancel={editing ? () => setEditing(false) : undefined}
          onConnected={(result) => {
            setEditing(false);
            showToast(`WhatsApp connected (${result.number}).${result.verified ? "" : " Now set up the webhook in Meta."}`);
            router.refresh();
          }}
        />
      ) : (
        canManage &&
        available &&
        connection && (
          <div className="mt-auto flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              Replace token
            </Button>
            <Button size="sm" variant="ghost" className="text-danger" loading={busy} onClick={() => void disconnect()}>
              Disconnect
            </Button>
          </div>
        )
      )}
      {available && !canManage && !connection && <p className="text-xs text-muted">Only owners and admins can connect WhatsApp.</p>}
    </Card>
  );
}
