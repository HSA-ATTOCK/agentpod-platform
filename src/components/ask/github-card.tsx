"use client";

import { CircleCheck, ExternalLink, GitBranch, Lock } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { connectGitHub, GITHUB_CLASSIC_TOKEN_URL, GITHUB_FINE_GRAINED_URL } from "@/components/integrations/hosting-client";
import type { ChatItem } from "@/types/chat";

type GitHubItem = Extract<ChatItem, { type: "github_request" }>;

/** How to make a GitHub token, in plain steps (shared by the chat card and the Integrations page). */
export function GitHubTokenSteps() {
  return (
    <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
      <li>
        Open{" "}
        <a href={GITHUB_CLASSIC_TOKEN_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
          GitHub → new token <ExternalLink aria-hidden="true" className="size-3" />
        </a>{" "}
        (sign in to GitHub first). The &ldquo;repo&rdquo; box is already ticked.
      </li>
      <li>Choose an expiry you&rsquo;re happy with, then press &ldquo;Generate token&rdquo; at the bottom.</li>
      <li>Copy the token (it starts with ghp_) and paste it below.</li>
      <li className="list-none text-subtle">
        Prefer to give Baba only some repositories? Make a{" "}
        <a href={GITHUB_FINE_GRAINED_URL} target="_blank" rel="noreferrer" className="font-medium text-accent underline">
          fine-grained token
        </a>{" "}
        instead: pick the repositories, and set Contents, Issues, Pull requests (and Administration, to make new repositories) to &ldquo;Read and write&rdquo;.
      </li>
    </ol>
  );
}

/** Secure box for a GitHub token. It goes to Baba's server only, never into the chat or to the AI. */
export function GitHubRequestCard({
  item,
  canManage,
  onUpdate,
  onSend,
  busy,
}: {
  item: GitHubItem;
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
      const result = await connectGitHub(token);
      setToken("");
      onUpdate({ status: "saved", login: result.login } as Partial<ChatItem>);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect GitHub.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Connect GitHub" className="rounded-card border border-border bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/20 bg-accent/10 text-accent">
          <GitBranch aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Connect GitHub</h3>
            <p className="text-xs text-muted">{item.reason || "So Baba can read your repositories and, with your OK, put code on them and publish them."}</p>
          </div>
          {item.status === "saved" ? (
            <div className="space-y-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-success">
                <CircleCheck aria-hidden="true" className="size-4" /> GitHub connected
                {item.login ? <span className="font-normal text-muted">as {item.login}</span> : null}
              </p>
              <Button size="sm" disabled={busy} onClick={() => onSend("I've connected GitHub. Please continue.")}>
                Continue
              </Button>
            </div>
          ) : canManage ? (
            <form noValidate onSubmit={save} className="space-y-3">
              <GitHubTokenSteps />
              {error && <Alert variant="error">{error}</Alert>}
              <PasswordInput id={`github-token-${item.id}`} label="GitHub token" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
              <Button type="submit" size="sm" loading={saving} loadingText="Checking with GitHub…">
                Connect
              </Button>
              <p className="flex items-start gap-1.5 text-[11px] text-subtle">
                <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" /> The token is checked with GitHub, encrypted, and only used by Baba&rsquo;s server. It&rsquo;s never shown in the chat or sent to the AI. Baba reads freely,
                but changes code, issues or settings only after you approve.
              </p>
            </form>
          ) : (
            <p className="text-sm text-muted">Only workspace owners and admins can connect GitHub. Ask one of them to continue.</p>
          )}
        </div>
      </div>
    </section>
  );
}
