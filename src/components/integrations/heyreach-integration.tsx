"use client";

import { BrandLogo } from "./brand-logo";
import { ExternalLink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PasswordInput } from "@/components/ui/password-input";
import { useToast } from "@/components/ui/toast";
import { connectHeyReach, disconnectHeyReach, HEYREACH_APP_URL } from "./hosting-client";
import { useIntegrationSearch } from "./integration-search";

export type HeyReachSummary = { accounts: number; connectedAt: string | null } | null;

/** HeyReach on the Integrations page: connect with an API key so Baba can run LinkedIn outreach. */
export function HeyReachIntegration({ connection, canManage, available }: { connection: HeyReachSummary; canManage: boolean; available: boolean }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [key, setKey] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function connect(event: FormEvent) {
    event.preventDefault();
    if (!key.trim()) {
      setError("Paste the API key first.");
      return;
    }
    setBusy("connect");
    setError(null);
    try {
      const result = await connectHeyReach(key);
      setKey("");
      setEditing(false);
      showToast(`HeyReach connected (${result.total} LinkedIn sender${result.total === 1 ? "" : "s"}).`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect HeyReach.");
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    if (!window.confirm("Disconnect HeyReach? Your campaigns keep running in HeyReach exactly as they are; Baba just can't see or change them any more.")) return;
    setBusy("disconnect");
    try {
      await disconnectHeyReach();
      showToast("HeyReach disconnected.");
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
          <BrandLogo brand="heyreach" name="HeyReach" size="sm" />
          <div>
            <p className="font-medium text-foreground">HeyReach (LinkedIn outreach)</p>
            <p className="text-xs text-muted">Baba reads your campaigns, inbox and stats, and with your OK sends replies, builds and starts campaigns, and manages leads, lists, tags and webhooks.</p>
          </div>
        </div>
        {connection ? <Badge tone="success">Connected</Badge> : <Badge>Not connected</Badge>}
      </div>
      {connection && (
        <p className="text-sm text-foreground">
          {connection.accounts} LinkedIn sender{connection.accounts === 1 ? "" : "s"}
          {connection.connectedAt ? ` · connected ${new Date(connection.connectedAt).toLocaleDateString()}` : ""}
        </p>
      )}
      {error && <Alert variant="error">{error}</Alert>}
      {showForm ? (
        <form noValidate onSubmit={connect} className="space-y-3">
          <p className="text-xs text-muted">
            In{" "}
            <a href={HEYREACH_APP_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
              HeyReach <ExternalLink aria-hidden="true" className="size-3" />
            </a>
            , go to Settings → Integrations → Public API, copy the API key and paste it here. It&rsquo;s checked with HeyReach, encrypted, and never shown again or sent to the AI.
          </p>
          <div className="max-w-sm">
            <PasswordInput id="heyreach-key" label="HeyReach API key" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" loading={busy === "connect"} loadingText="Checking with HeyReach…">
              {connection ? "Replace key" : "Connect HeyReach"}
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
              Replace key
            </Button>
            <Button size="sm" variant="ghost" className="text-danger" loading={busy === "disconnect"} onClick={() => void disconnect()}>
              Disconnect
            </Button>
          </div>
        )
      )}
      {available && !canManage && !connection && <p className="text-xs text-muted">Only owners and admins can connect HeyReach.</p>}
    </Card>
  );
}

/** Its own section ("LinkedIn outreach"), hidden while the page's search doesn't match it. */
export function HeyReachSection(props: { connection: HeyReachSummary; canManage: boolean; available: boolean }) {
  const search = useIntegrationSearch();
  return (
    <section className={search.visible("heyreach") ? "space-y-3" : "hidden"} aria-labelledby="outreach-heading">
      <div>
        <h2 id="outreach-heading" className="text-base font-semibold text-foreground">
          LinkedIn outreach
        </h2>
        <p className="text-sm text-muted">Connect HeyReach and run your LinkedIn campaigns from the chat. Or just ask Baba &ldquo;connect HeyReach&rdquo;.</p>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <HeyReachIntegration {...props} />
      </div>
    </section>
  );
}
