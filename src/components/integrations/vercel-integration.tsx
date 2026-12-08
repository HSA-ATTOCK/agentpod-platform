"use client";

import { CircleCheck, ExternalLink, Triangle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { selectClasses } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { useToast } from "@/components/ui/toast";
import { useIntegrationSearch } from "./integration-search";
import { chooseVercelTeam, connectVercel, disconnectVercel, VERCEL_TOKENS_URL, type VercelTeamOption } from "./hosting-client";

export type VercelSummary = {
  username: string;
  email: string;
  teamId: string | null;
  teamName: string | null;
  teams: VercelTeamOption[];
  deployments: { project: string; url: string; id: string; at: string; production: boolean }[];
} | null;

/** Vercel on the Integrations page: connect with a token, choose the team, see recent deploys. */
export function VercelIntegration({ connection, canManage, available, children }: { connection: VercelSummary; canManage: boolean; available: boolean; children?: ReactNode }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [token, setToken] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"connect" | "team" | "disconnect" | null>(null);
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
      const result = await connectVercel(token);
      setToken("");
      setEditing(false);
      showToast(`Vercel connected as ${result.username}.`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect Vercel.");
    } finally {
      setBusy(null);
    }
  }

  async function changeTeam(teamId: string) {
    setBusy("team");
    setError(null);
    try {
      const result = await chooseVercelTeam(teamId || null);
      showToast(`New projects go to ${result.teamName ? `the team ${result.teamName}` : "your personal account"}.`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't change the team.");
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    if (!window.confirm("Disconnect Vercel? Sites already on Vercel stay online; Baba just can't deploy any more. You can also delete the token at vercel.com/account/tokens.")) return;
    setBusy("disconnect");
    try {
      await disconnectVercel();
      showToast("Vercel disconnected.");
      router.refresh();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't disconnect.");
    } finally {
      setBusy(null);
    }
  }

  const showForm = canManage && available && (!connection || editing);
  const search = useIntegrationSearch();
  const showVercel = search.visible("vercel");
  // The Hostinger and Cloudflare cards (children) hide themselves when they don't match; the section goes when none does
  const showSection = showVercel || search.visible("hostinger") || search.visible("cloudflare");

  return (
    <section className={showSection ? "space-y-3" : "hidden"} aria-labelledby="vercel-heading">
      {toast}
      <div>
        <h2 id="vercel-heading" className="text-base font-semibold text-foreground">
          Websites &amp; hosting
        </h2>
        <p className="text-sm text-muted">Put the websites and apps Baba builds on your own Vercel or Cloudflare account, and let Baba connect your domain (DNS at Hostinger or Cloudflare). Or just ask Baba &ldquo;put my website on Cloudflare with my domain&rdquo;.</p>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
      <Card className={showVercel ? "flex flex-col gap-3 p-4" : "hidden"}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-foreground text-background">
              <Triangle aria-hidden="true" className="size-4 fill-current" />
            </span>
            <div>
              <p className="font-medium text-foreground">Vercel</p>
              <p className="text-xs text-muted">Deploys need your approval each time; custom domains too.</p>
            </div>
          </div>
          {connection ? <Badge tone="success">Connected</Badge> : <Badge>Not connected</Badge>}
        </div>

        {connection && (
          <div className="space-y-3 text-sm">
            <p className="flex items-center gap-1.5 text-foreground">
              <CircleCheck aria-hidden="true" className="size-4 text-success" />
              {connection.username}
              {connection.email && <span className="text-xs text-subtle">{connection.email}</span>}
            </p>
            {connection.teams.length > 0 && (
              <label className="block max-w-sm space-y-1.5">
                <span className="text-xs font-semibold text-muted">New projects go to</span>
                <select className={selectClasses} value={connection.teamId ?? ""} disabled={!canManage || busy === "team"} onChange={(e) => void changeTeam(e.target.value)}>
                  <option value="">Personal account ({connection.username})</option>
                  {connection.teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      Team: {t.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {connection.deployments.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-muted">Recent deploys by Baba</p>
                <ul className="space-y-1">
                  {connection.deployments.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center gap-x-2 text-xs">
                      <span className="font-medium text-foreground">{d.project}</span>
                      <a href={d.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent underline">
                        {d.url.replace(/^https:\/\//, "")} <ExternalLink aria-hidden="true" className="size-3" />
                      </a>
                      <span className="text-subtle">
                        {d.production ? "live" : "test"} · {new Date(d.at).toLocaleDateString()}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {error && <Alert variant="error">{error}</Alert>}

        {showForm ? (
          <form noValidate onSubmit={connect} className="space-y-3">
            <p className="text-xs text-muted">
              Create a token at{" "}
              <a href={VERCEL_TOKENS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
                vercel.com/account/tokens <ExternalLink aria-hidden="true" className="size-3" />
              </a>{" "}
              (Create Token, a name like &ldquo;Baba&rdquo;, your account or team as the scope), then paste it here. It&rsquo;s checked with Vercel, encrypted, and never shown again or sent to the AI.
            </p>
            <div className="max-w-sm">
              <PasswordInput id="vercel-token" label="Vercel token" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" loading={busy === "connect"} loadingText="Checking with Vercel…">
                {connection ? "Replace token" : "Connect Vercel"}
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
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                Replace token
              </Button>
              <Button size="sm" variant="ghost" className="text-danger" loading={busy === "disconnect"} onClick={() => void disconnect()}>
                Disconnect
              </Button>
            </div>
          )
        )}
        {!available && <p className="text-xs text-muted">Connected tools aren&rsquo;t set up on this server yet (SUPABASE_SECRET_KEY is missing).</p>}
        {available && !canManage && !connection && <p className="text-xs text-muted">Only owners and admins can connect Vercel.</p>}
      </Card>
      {children}
      </div>
    </section>
  );
}
