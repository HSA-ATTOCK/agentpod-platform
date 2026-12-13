"use client";

import { useState } from "react";
import { Button, buttonClasses } from "@/components/ui/button";
import { LocalTime } from "@/components/ui/local-time";

export type SupportState = { kind: "none" } | { kind: "member" } | { kind: "support"; expiresAt: string };

/**
 * Admin → a workspace (or one of its chats): join it as Baba support to see and use its chats like a
 * member, open them, or leave. Joining adds you as a member for 24 hours, tells its owners and goes
 * in its audit log (src/lib/platform/support-access.ts).
 */
export function SupportAccess({ workspaceId, chatId, state, workspaceName }: { workspaceId: string; chatId?: string; state: SupportState; workspaceName: string }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openLink = `/ask?ws=${workspaceId}${chatId ? `&c=${chatId}` : ""}`;

  async function call(action: "join" | "leave") {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/workspaces/${workspaceId}/support`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, chatId }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; link?: string };
      if (!response.ok) {
        setError(data.error ?? `The server answered ${response.status}.`);
        return;
      }
      if (action === "join") window.location.assign(data.link ?? openLink);
      else window.location.reload();
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const what = chatId ? "this chat" : "its chats";
  return (
    <div className="space-y-3 rounded-card border border-border bg-surface p-4" data-testid="support-access">
      {state.kind === "member" && (
        <>
          <p className="text-sm text-muted">You&apos;re a member of this workspace, so you can use {what} in the app like anyone else there.</p>
          <a href={openLink} className={buttonClasses({ size: "sm", className: "w-fit" })}>
            {chatId ? "Open this chat in the app" : "Open its chats in the app"}
          </a>
        </>
      )}
      {state.kind === "support" && (
        <>
          <p className="text-sm text-muted">
            You&apos;re in {workspaceName} as Baba support until <LocalTime iso={state.expiresAt} />. You can send messages and approve Baba&apos;s steps like a member; they&apos;re marked
            &quot;Baba support&quot;.
          </p>
          <div className="flex flex-wrap gap-2">
            <a href={openLink} className={buttonClasses({ size: "sm" })}>
              {chatId ? "Open this chat and send messages" : "Open its chats"}
            </a>
            <Button size="sm" variant="secondary" onClick={() => call("join")} disabled={busy}>
              24 more hours
            </Button>
            <Button size="sm" variant="secondary" onClick={() => call("leave")} disabled={busy}>
              {busy ? "Working…" : "Leave the workspace"}
            </Button>
          </div>
        </>
      )}
      {state.kind === "none" && !confirming && (
        <>
          <p className="text-sm text-muted">This view is read-only. To send messages in {what} like a real user, join the workspace as Baba support.</p>
          <Button size="sm" onClick={() => setConfirming(true)}>
            {chatId ? "Join to send messages in this chat" : "Join to use its chats"}
          </Button>
        </>
      )}
      {state.kind === "none" && confirming && (
        <>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>You&apos;re added to {workspaceName} as a member for 24 hours (then removed automatically; you can leave sooner).</li>
            <li>You can send messages, answer Baba and approve its steps. You can&apos;t change their team, billing or settings.</li>
            <li>Its owners get a notice and an email, it shows in their audit log, and your messages are marked &quot;Baba support&quot;.</li>
            <li>What Baba does for your messages costs this workspace&apos;s money, like any member&apos;s.</li>
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => call("join")} disabled={busy}>
              {busy ? "Joining…" : "Join and open"}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </Button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
