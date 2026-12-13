"use client";

import { BrandLogo } from "./brand-logo";
import { useIntegrationSearch } from "./integration-search";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { GitHubTokenSteps } from "@/components/ask/github-card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PasswordInput } from "@/components/ui/password-input";
import { useToast } from "@/components/ui/toast";
import { connectGitHub, disconnectGitHub } from "./hosting-client";

export type GitHubSummary = { login: string; orgs: string[]; connectedAt: string | null } | null;

/** GitHub on the Integrations page: connect with a token so Baba can read repositories and, with approval, change them. */
export function GitHubIntegration({ connection, canManage, available }: { connection: GitHubSummary; canManage: boolean; available: boolean }) {
  const router = useRouter();
  const search = useIntegrationSearch();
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
      const result = await connectGitHub(token);
      setToken("");
      setEditing(false);
      showToast(`GitHub connected as ${result.login}.`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect GitHub.");
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    if (!window.confirm("Disconnect GitHub? Your repositories stay exactly as they are; Baba just can't read or change them any more. (You can also delete the token on GitHub.)")) return;
    setBusy("disconnect");
    try {
      await disconnectGitHub();
      showToast("GitHub disconnected.");
      router.refresh();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't disconnect.");
    } finally {
      setBusy(null);
    }
  }

  const showForm = canManage && available && (!connection || editing);

  return (
    <section className={search.visible("github") ? "space-y-3" : "hidden"} aria-labelledby="github-heading">
      <div>
        <h2 id="github-heading" className="text-base font-semibold text-foreground">
          Code
        </h2>
        <p className="text-sm text-muted">Connect GitHub and ask Baba to make a repository, put your website or app on it, read code and issues, or publish a repository on Vercel. Or just ask Baba &ldquo;connect GitHub&rdquo;.</p>
      </div>
      <Card className="flex flex-col gap-3 p-4 lg:max-w-[calc(50%-0.375rem)]">
        {toast}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-3">
            <BrandLogo brand="github" name="GitHub" size="sm" />
            <div>
              <p className="font-medium text-foreground">GitHub (code)</p>
              <p className="text-xs text-muted">
                Baba reads your repositories, files, issues and pull requests. With your OK it makes repositories, puts websites and app code on them, answers issues, merges pull requests and puts a
                repository live on Vercel.
              </p>
            </div>
          </div>
          {connection ? <Badge tone="success">Connected</Badge> : <Badge>Not connected</Badge>}
        </div>
        {connection && (
          <p className="text-sm text-foreground">
            Connected as <span className="font-medium">{connection.login}</span>
            {connection.orgs.length ? ` · organisations: ${connection.orgs.join(", ")}` : ""}
            {connection.connectedAt ? ` · since ${new Date(connection.connectedAt).toLocaleDateString()}` : ""}
          </p>
        )}
        {error && <Alert variant="error">{error}</Alert>}
        {showForm ? (
          <form noValidate onSubmit={connect} className="space-y-3">
            <GitHubTokenSteps />
            <div className="max-w-sm">
              <PasswordInput id="github-token" label="GitHub token" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
            </div>
            <p className="text-[11px] text-subtle">It&rsquo;s checked with GitHub, encrypted, and never shown again or sent to the AI.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" loading={busy === "connect"} loadingText="Checking with GitHub…">
                {connection ? "Replace token" : "Connect GitHub"}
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
        {available && !canManage && !connection && <p className="text-xs text-muted">Only owners and admins can connect GitHub.</p>}
      </Card>
    </section>
  );
}
