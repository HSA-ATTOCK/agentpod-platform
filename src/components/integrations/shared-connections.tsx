"use client";

import { Share2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldLabelClasses, Input, selectClasses, selectClassesFor } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { accessLabel, type ShareAccess } from "@/lib/integrations/sharing-core";
import type { SharingView } from "@/lib/integrations/sharing";

const ACCESS_HELP: Record<ShareAccess, string> = {
  read: "Their Baba can look things up (emails, records, stats) but can't send, post or change anything.",
  write: "Their Baba can also send, post and change things, asking their team for OK first, as usual.",
};

async function call(method: "POST" | "PATCH", body: Record<string, unknown>) {
  const response = await fetch("/api/integrations/shares", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = (await response.json().catch(() => ({}))) as { error?: string; emailSent?: boolean };
  if (!response.ok) throw new Error(result.error ?? "That didn't work. Try again.");
  return result;
}

/**
 * Integrations → Shared connections: share one of this workspace's connections with another workspace (by
 * its owner's email), answer invites, and see or stop what's shared. Logins are never shown or sent: the
 * other workspace's Baba uses the original through Baba's server.
 */
export function SharedConnections({ view, canManage, currentWorkspaceId }: { view: SharingView; canManage: boolean; currentWorkspaceId: string }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [integrationId, setIntegrationId] = useState(view.shareable[0]?.id ?? "");
  const [email, setEmail] = useState("");
  const [access, setAccess] = useState<ShareAccess>("read");
  const ownsCurrent = view.ownedWorkspaces.some((w) => w.id === currentWorkspaceId);
  const [target, setTarget] = useState<Record<string, string>>({});
  const targetFor = (id: string) => target[id] ?? (ownsCurrent ? currentWorkspaceId : (view.ownedWorkspaces[0]?.id ?? ""));

  async function run(key: string, action: () => Promise<string>) {
    setBusy(key);
    setError(null);
    try {
      showToast(await action());
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  function share(event: FormEvent) {
    event.preventDefault();
    if (!integrationId || !email.trim()) {
      setError("Choose a connection and type the other workspace owner's email.");
      return;
    }
    void run("share", async () => {
      const result = await call("POST", { integrationId, email, access });
      setEmail("");
      return result.emailSent ? `Shared. We emailed ${email.trim()} to accept it.` : `Shared. Ask ${email.trim()} to open Integrations in Baba to accept it.`;
    });
  }

  if (!view.available) {
    return (
      <section id="shared-connections" className="scroll-mt-20 space-y-2">
        <h2 className="text-base font-semibold text-foreground">Shared connections</h2>
        <p className="text-sm text-muted">Sharing connections with other workspaces needs a database update. Ask your platform admin.</p>
      </section>
    );
  }

  const nothing = !canManage && !view.invites.length && !view.incoming.length;
  if (nothing) return null;

  return (
    <section id="shared-connections" data-testid="shared-connections" className="scroll-mt-20 space-y-4">
      {toast}
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          <Share2 aria-hidden="true" className="size-4 text-accent" /> Shared connections
        </h2>
        <p className="text-sm text-muted">Let another workspace&rsquo;s Baba use one of your connections. The login stays here and is never shown or sent to them. Stop sharing any time.</p>
      </div>
      {error && <Alert variant="error">{error}</Alert>}

      {view.invites.map((invite) => (
        <Card key={invite.id} className="flex flex-col gap-3 border-accent/40 p-4" data-testid="share-invite">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="text-sm text-foreground">
              <span className="font-medium">{invite.from}</span> wants to share <span className="font-medium">{invite.name}</span> with you.
            </p>
            <Badge tone={invite.access === "write" ? "warning" : "info"}>{accessLabel(invite.access)}</Badge>
          </div>
          <p className="text-xs text-muted">{ACCESS_HELP[invite.access]} Their login stays with them.</p>
          {view.ownedWorkspaces.length ? (
            <div className="flex flex-wrap items-end gap-2">
              {view.ownedWorkspaces.length > 1 && (
                <label className="flex flex-col gap-1">
                  <span className={fieldLabelClasses}>Add it to</span>
                  <select className={selectClassesFor({ size: "sm", width: "w-56" })} value={targetFor(invite.id)} onChange={(e) => setTarget({ ...target, [invite.id]: e.target.value })}>
                    {view.ownedWorkspaces.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <Button
                size="sm"
                loading={busy === `accept-${invite.id}`}
                onClick={() =>
                  void run(`accept-${invite.id}`, async () => {
                    await call("PATCH", { id: invite.id, action: "accept", workspaceId: targetFor(invite.id) });
                    const name = view.ownedWorkspaces.find((w) => w.id === targetFor(invite.id))?.name ?? "your workspace";
                    return `${invite.name} added to ${name}.`;
                  })
                }
              >
                Accept{view.ownedWorkspaces.length === 1 ? ` into ${view.ownedWorkspaces[0].name}` : ""}
              </Button>
              <Button size="sm" variant="ghost" loading={busy === `decline-${invite.id}`} onClick={() => void run(`decline-${invite.id}`, async () => (await call("PATCH", { id: invite.id, action: "decline" }), "Declined."))}>
                Decline
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">Only a workspace owner can accept it. You don&rsquo;t own a workspace yet.</p>
          )}
        </Card>
      ))}

      {view.incoming.length > 0 && (
        <Card className="space-y-2 p-4">
          <p className="text-sm font-medium text-foreground">Shared with this workspace</p>
          <ul className="divide-y divide-border">
            {view.incoming.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="share-incoming">
                <div className="min-w-0">
                  <p className="truncate text-sm text-foreground">{item.name}</p>
                  <p className="text-xs text-muted">From {item.from}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={item.access === "write" ? "warning" : "info"}>{accessLabel(item.access)}</Badge>
                  {canManage && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-danger"
                      loading={busy === `stop-${item.id}`}
                      onClick={() => {
                        if (!window.confirm(`Remove ${item.name} from this workspace? Baba here won't be able to use it any more.`)) return;
                        void run(`stop-${item.id}`, async () => (await call("PATCH", { id: item.id, action: "stop" }), `${item.name} removed.`));
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {canManage && (
        <Card className="space-y-4 p-4">
          <p className="text-sm font-medium text-foreground">Share a connection</p>
          {view.shareable.length ? (
            <form noValidate onSubmit={share} className="space-y-3" data-testid="share-form">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className={fieldLabelClasses}>Connection</span>
                  <select className={selectClasses} value={integrationId} onChange={(e) => setIntegrationId(e.target.value)}>
                    {view.shareable.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <Input id="share-email" type="email" label="Other workspace owner's email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="owner@theircompany.com" />
              </div>
              <fieldset className="space-y-2">
                <legend className={fieldLabelClasses}>What their Baba may do with it</legend>
                {(["read", "write"] as const).map((a) => (
                  <label key={a} className="flex cursor-pointer items-start gap-2 rounded-control border border-border p-2.5 has-[:checked]:border-accent">
                    <input type="radio" name="share-access" value={a} checked={access === a} onChange={() => setAccess(a)} className="mt-0.5" />
                    <span>
                      <span className="block text-sm font-medium text-foreground">{accessLabel(a)}</span>
                      <span className="block text-xs text-muted">{ACCESS_HELP[a]}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <Button type="submit" size="sm" loading={busy === "share"} loadingText="Sharing…">
                Share
              </Button>
            </form>
          ) : (
            <p className="text-sm text-muted">Connect something above first (WhatsApp and setup apps can&rsquo;t be shared).</p>
          )}

          {view.outgoing.length > 0 && (
            <div className="space-y-1">
              <p className={fieldLabelClasses}>Shared by this workspace</p>
              <ul className="divide-y divide-border">
                {view.outgoing.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="share-outgoing">
                    <div className="min-w-0">
                      <p className="truncate text-sm text-foreground">{item.name}</p>
                      <p className="truncate text-xs text-muted">
                        {item.status === "accepted" ? `Used by ${item.workspace ?? "their workspace"} (${item.email})` : `Waiting for ${item.email} to accept`}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        aria-label={`What ${item.email}'s Baba may do`}
                        className={selectClassesFor({ size: "xs", width: "w-36" })}
                        value={item.access}
                        disabled={busy !== null}
                        onChange={(e) => {
                          const next = e.target.value as ShareAccess;
                          void run(`access-${item.id}`, async () => (await call("PATCH", { id: item.id, action: "access", access: next }), `Now ${accessLabel(next).toLowerCase()}.`));
                        }}
                      >
                        <option value="read">{accessLabel("read")}</option>
                        <option value="write">{accessLabel("write")}</option>
                      </select>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        loading={busy === `stop-${item.id}`}
                        onClick={() => {
                          if (!window.confirm(`Stop sharing ${item.name} with ${item.workspace ?? item.email}? Their Baba can't use it from now on.`)) return;
                          void run(`stop-${item.id}`, async () => (await call("PATCH", { id: item.id, action: "stop" }), "Sharing stopped."));
                        }}
                      >
                        Stop sharing
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}
    </section>
  );
}
