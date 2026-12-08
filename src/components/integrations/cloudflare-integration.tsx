"use client";

import { Cloud, ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { CloudflareTokenSteps } from "@/components/ask/cloudflare-card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldLabelClasses, Input, selectClassesFor } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { useToast } from "@/components/ui/toast";
import { chooseCloudflareAccount, connectCloudflare, disconnectCloudflare } from "./hosting-client";

export type CloudflareSummary = {
  accountId: string;
  accountName: string;
  accounts: { id: string; name: string }[];
  subdomain: string | null;
  connectedAt: string;
  deployments: { worker: string; url: string; at: string; domains: string[] }[];
} | null;

/** Cloudflare on the Integrations page: connect with an API token so Baba can host websites there and connect domains. */
export function CloudflareIntegration({ connection, canManage, available }: { connection: CloudflareSummary; canManage: boolean; available: boolean }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [token, setToken] = useState("");
  const [accountId, setAccountId] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"connect" | "disconnect" | "account" | null>(null);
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
      const result = await connectCloudflare(token, accountId);
      setToken("");
      setAccountId("");
      setEditing(false);
      showToast(`Cloudflare connected (${result.accountName}).`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect Cloudflare.");
    } finally {
      setBusy(null);
    }
  }

  async function chooseAccount(id: string) {
    setBusy("account");
    try {
      const result = await chooseCloudflareAccount(id);
      showToast(`Baba now uses the account "${result.accountName}".`);
      router.refresh();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't switch the account.");
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    if (!window.confirm("Disconnect Cloudflare? Your sites and domains on Cloudflare stay exactly as they are; Baba just can't change them any more.")) return;
    setBusy("disconnect");
    try {
      await disconnectCloudflare();
      showToast("Cloudflare disconnected.");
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
            <Cloud aria-hidden="true" className="size-4" />
          </span>
          <div>
            <p className="font-medium text-foreground">Cloudflare (hosting and domains)</p>
            <p className="text-xs text-muted">Puts your websites on your own Cloudflare account and connects your domain. Every deploy and domain change needs your approval; email records are left alone.</p>
          </div>
        </div>
        {connection ? <Badge tone="success">Connected</Badge> : <Badge>Not connected</Badge>}
      </div>
      {connection && (
        <div className="space-y-2 text-sm text-foreground">
          <p>
            Account <strong>{connection.accountName}</strong>
            {connection.subdomain ? ` · sites at <name>.${connection.subdomain}.workers.dev` : " · no workers.dev address yet (pick one in Cloudflare → Workers & Pages)"}
          </p>
          {canManage && available && connection.accounts.length > 1 && (
            <div className="max-w-xs">
              <label htmlFor="cloudflare-account-choice" className={`${fieldLabelClasses} mb-1.5`}>
                Account Baba uses
              </label>
              <select
                id="cloudflare-account-choice"
                className={selectClassesFor({ size: "sm" })}
                value={connection.accountId}
                disabled={busy === "account"}
                onChange={(e) => void chooseAccount(e.target.value)}
              >
                {connection.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {connection.deployments.length > 0 && (
            <ul className="space-y-1 text-xs text-muted">
              {connection.deployments.slice(0, 5).map((d) => {
                const address = d.domains[0] ?? d.url;
                return (
                  <li key={d.worker} className="flex flex-wrap items-center gap-x-1.5">
                    <span className="font-medium text-foreground">{d.worker}</span>
                    {address && (
                      <a href={address} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent underline">
                        {address.replace(/^https:\/\//, "")} <ExternalLink aria-hidden="true" className="size-3" />
                      </a>
                    )}
                    <span>· {new Date(d.at).toLocaleDateString()}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {error && <Alert variant="error">{error}</Alert>}
      {showForm ? (
        <form noValidate onSubmit={connect} className="space-y-3">
          <CloudflareTokenSteps />
          <p className="text-xs text-muted">It&rsquo;s checked with Cloudflare, encrypted, and never shown again or sent to the AI.</p>
          <div className="max-w-sm space-y-3">
            <PasswordInput id="cloudflare-token" label="Cloudflare API token" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
            <Input
              id="cloudflare-account-id"
              label="Account ID (optional)"
              hint="Only needed if Baba can't find your account."
              autoComplete="off"
              spellCheck={false}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" loading={busy === "connect"} loadingText="Checking with Cloudflare…">
              {connection ? "Replace token" : "Connect Cloudflare"}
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
      {available && !canManage && !connection && <p className="text-xs text-muted">Only owners and admins can connect Cloudflare.</p>}
    </Card>
  );
}
