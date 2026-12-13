"use client";

import { BrandLogo } from "./brand-logo";
import { ExternalLink, Zap } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { N8nKeySteps } from "@/components/ask/n8n-card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { routes } from "@/config/routes";
import { AUTOMATION_STARTERS, automationIdeas, type AutomationIdea } from "@/lib/integrations/n8n-ideas";
import { PasswordInput } from "@/components/ui/password-input";
import { useToast } from "@/components/ui/toast";
import { connectN8n, disconnectN8n } from "./hosting-client";
import { useIntegrationSearch } from "./integration-search";

export type N8nSummary = { baseUrl: string; workflows: number; connectedAt: string | null } | null;

/** n8n on the Integrations page: the workspace's own n8n, where Baba builds, tests and switches on workflows. */
export function N8nSection({ connection, canManage, available, connected = [] }: { connection: N8nSummary; canManage: boolean; available: boolean; connected?: string[] }) {
  const search = useIntegrationSearch();
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [baseUrl, setBaseUrl] = useState("");
  const [key, setKey] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function connect(event: FormEvent) {
    event.preventDefault();
    if (!baseUrl.trim() || !key.trim()) {
      setError("Paste your n8n address and the API key first.");
      return;
    }
    setBusy("connect");
    setError(null);
    try {
      const result = await connectN8n(baseUrl, key);
      setKey("");
      setEditing(false);
      showToast(`n8n connected (${result.total}${result.more ? "+" : ""} workflow${result.total === 1 ? "" : "s"}).`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect n8n.");
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    if (!window.confirm("Disconnect n8n? Your workflows keep running in n8n exactly as they are; Baba just can't see or change them any more.")) return;
    setBusy("disconnect");
    try {
      await disconnectN8n();
      showToast("n8n disconnected.");
      router.refresh();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't disconnect.");
    } finally {
      setBusy(null);
    }
  }

  const showForm = canManage && available && (!connection || editing);
  return (
    <section className={search.visible("n8n") ? "space-y-3" : "hidden"} aria-labelledby="n8n-heading">
      <div>
        <h2 id="n8n-heading" className="text-base font-semibold text-foreground">
          Automations
        </h2>
        <p className="text-sm text-muted">Connect your n8n and tell Baba what to automate: it plans the workflow, asks for what it needs, builds it, tests it and switches it on. Or just ask Baba &ldquo;connect n8n&rdquo;.</p>
      </div>
      <Card className="flex flex-col gap-3 p-4 lg:max-w-[calc(50%-0.375rem)]">
        {toast}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-3">
            <BrandLogo brand="n8n" name="n8n" size="sm" />
            <div>
              <p className="font-medium text-foreground">n8n (workflow automation)</p>
              <p className="text-xs text-muted">n8n Cloud or your own n8n. Baba reads your workflows and runs, and with your OK saves, test-runs, switches on and deletes workflows.</p>
            </div>
          </div>
          {connection ? <Badge tone="success">Connected</Badge> : <Badge>Not connected</Badge>}
        </div>
        {connection && (
          <p className="flex flex-wrap items-center gap-1 text-sm text-foreground">
            <a href={connection.baseUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
              {new URL(connection.baseUrl).host} <ExternalLink aria-hidden="true" className="size-3" />
            </a>
            <span>
              · {connection.workflows} workflow{connection.workflows === 1 ? "" : "s"}
              {connection.connectedAt ? ` · connected ${new Date(connection.connectedAt).toLocaleDateString()}` : ""}
            </span>
          </p>
        )}
        {error && <Alert variant="error">{error}</Alert>}
        {showForm ? (
          <form noValidate onSubmit={connect} className="space-y-3">
            <N8nKeySteps />
            <div className="max-w-sm space-y-3">
              <Input id="n8n-url" label="Your n8n address" placeholder="https://yourname.app.n8n.cloud" autoComplete="off" spellCheck={false} inputMode="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
              <PasswordInput id="n8n-key" label="n8n API key" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
            </div>
            <p className="text-xs text-muted">The key is checked with your n8n, encrypted, and never shown again or sent to the AI.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" loading={busy === "connect"} loadingText="Checking with n8n…">
                {connection ? "Replace key" : "Connect n8n"}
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
        {available && !canManage && !connection && <p className="text-xs text-muted">Only owners and admins can connect n8n.</p>}
      </Card>
      {connection && (
        <div className="grid gap-3 lg:grid-cols-2">
          <IdeaList id="n8n-ideas" title="Ideas for your connected tools" ideas={automationIdeas(connected)} empty="Connect Shopify, HubSpot, QuickBooks, Xero, Gmail, Outlook or Slack above and Baba suggests automations that join them up." />
          <IdeaList id="n8n-starters" title="Ready-made starters" ideas={AUTOMATION_STARTERS} />
        </div>
      )}
    </section>
  );
}

/** "Build an n8n workflow that checks… Plan it first…" → "Checks…". */
function shortText(prompt: string) {
  const text = prompt.replace(/^Build an n8n workflow(: | that | )/, "").replace(/ Plan it first.*$/, "");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A list of automation ideas; each opens a new chat where Baba plans the workflow first. */
function IdeaList({ id, title, ideas, empty }: { id: string; title: string; ideas: AutomationIdea[]; empty?: string }) {
  return (
    <Card className="p-4" aria-labelledby={id}>
      <h3 id={id} className="mb-2 text-sm font-semibold text-foreground">
        {title}
      </h3>
      {ideas.length === 0 ? (
        <p className="text-xs text-muted">{empty}</p>
      ) : (
        <ul className="space-y-1">
          {ideas.map((idea) => (
            <li key={idea.title}>
              <Link
                href={`${routes.ask}?prompt=${encodeURIComponent(idea.prompt)}`}
                title={idea.prompt}
                className="flex min-h-11 items-start gap-2 rounded-lg px-2 py-2 text-sm text-foreground hover:bg-surface-raised"
              >
                <Zap aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
                <span>
                  <span className="font-medium">{idea.title}</span>
                  <span className="block text-xs text-muted">{shortText(idea.prompt)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-subtle">Baba shows you the plan first and asks before saving anything in n8n.</p>
    </Card>
  );
}
