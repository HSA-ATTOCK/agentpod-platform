"use client";

import { ExternalLink, Globe } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PasswordInput } from "@/components/ui/password-input";
import { useToast } from "@/components/ui/toast";
import { connectHostinger, disconnectHostinger, HOSTINGER_TOKENS_URL } from "./hosting-client";

export type HostingerSummary = { domains: number; connectedAt: string | null } | null;

/** Hostinger on the Integrations page: connect with an API token so Baba can set domains' DNS. */
export function HostingerIntegration({ connection, canManage, available }: { connection: HostingerSummary; canManage: boolean; available: boolean }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [token, setToken] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function connect(event: FormEvent) {
    event.preventDefault();
    if (!token.trim()) {
      setError("Paste the token first.");
      return;
    }
    setBusy("connect");
    setError(null);
    try {
      const result = await connectHostinger(token);
      setToken("");
      setEditing(false);
      showToast(`Hostinger connected (${result.domains.length} domain${result.domains.length === 1 ? "" : "s"}).`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect Hostinger.");
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    if (!window.confirm("Disconnect Hostinger? Your domains and DNS stay exactly as they are; Baba just can't change them any more.")) return;
    setBusy("disconnect");
    try {
      await disconnectHostinger();
      showToast("Hostinger disconnected.");
      router.refresh();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't disconnect.");
    } finally {
      setBusy(null);
    }
  }

  const showForm = canManage && available && (!connection || editing);

  return (
    <Card className="flex flex-col gap-3 p-4">
      {toast}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/20 bg-accent/10 text-accent">
            <Globe aria-hidden="true" className="size-4" />
          </span>
          <div>
            <p className="font-medium text-foreground">Hostinger (domains and DNS)</p>
            <p className="text-xs text-muted">Points your domain at your Vercel site. Every change needs your approval; email records are left alone.</p>
          </div>
        </div>
        {connection ? <Badge tone="success">Connected</Badge> : <Badge>Not connected</Badge>}
      </div>
      {connection && (
        <p className="text-sm text-foreground">
          {connection.domains} domain{connection.domains === 1 ? "" : "s"} in the account{connection.connectedAt ? ` · connected ${new Date(connection.connectedAt).toLocaleDateString()}` : ""}
        </p>
      )}
      {error && <Alert variant="error">{error}</Alert>}
      {showForm ? (
        <form noValidate onSubmit={connect} className="space-y-3">
          <p className="text-xs text-muted">
            Make an API token in{" "}
            <a href={HOSTINGER_TOKENS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
              hPanel → Account → API <ExternalLink aria-hidden="true" className="size-3" />
            </a>
            , then paste it here. It&rsquo;s checked with Hostinger, encrypted, and never shown again or sent to the AI.
          </p>
          <div className="max-w-sm">
            <PasswordInput id="hostinger-token" label="Hostinger API token" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" loading={busy === "connect"} loadingText="Checking with Hostinger…">
              {connection ? "Replace token" : "Connect Hostinger"}
            </Button>
            {editing && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      ) : (
        canManage &&
        available &&
        connection && (
          <div className="mt-auto flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              Replace token
            </Button>
            <Button size="sm" variant="ghost" className="text-danger" loading={busy === "disconnect"} onClick={() => void disconnect()}>
              Disconnect
            </Button>
          </div>
        )
      )}
      {available && !canManage && !connection && <p className="text-xs text-muted">Only owners and admins can connect Hostinger.</p>}
    </Card>
  );
}
