"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { switchWorkspace } from "@/lib/data/workspace-cookie";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

/** The database's reason, in plain words. */
function friendly(message: string | undefined, fallback: string) {
  if (!message) return fallback;
  if (/two-step/i.test(message)) return "Finish two-step verification first.";
  if (/waiting for approval/i.test(message)) return "Your account is still waiting for approval.";
  if (/too short/i.test(message)) return "Give the workspace a name (at least 2 characters).";
  if (/10 workspaces/i.test(message)) return "You already own 10 workspaces, the most allowed.";
  if (/not found/i.test(message)) return "This invite is no longer open.";
  return fallback;
}

/** "+ New workspace": a name field that creates the workspace and opens it. */
export function NewWorkspace({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { data, error: rpcError } = await getSupabaseBrowser().rpc("create_workspace", { workspace_name: name });
    if (data) return switchWorkspace(data, "/settings");
    setBusy(false);
    setError(friendly(rpcError?.message, "Couldn't create the workspace. Please try again."));
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn("flex min-h-10 w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-muted hover:bg-border hover:text-foreground", className)}
      >
        <Plus aria-hidden="true" className="size-4 shrink-0" /> New workspace
      </button>
    );
  }
  return (
    <form onSubmit={create} className={cn("space-y-2 px-2.5 py-2", className)}>
      <label className="block space-y-1">
        <span className="text-xs font-medium text-foreground">Workspace name</span>
        <input
          autoFocus
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setOpen(false))}
          placeholder="e.g. Spice Route"
          className="h-10 w-full rounded-md border border-border bg-surface px-2.5 text-sm text-foreground placeholder:text-subtle focus:border-accent focus:outline-none"
        />
      </label>
      <p className="text-[11px] text-subtle">A separate space with its own chats, team, memory and spending. You&apos;ll be its owner.</p>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || name.trim().length < 2} className="min-h-9 rounded-md bg-accent px-3 text-xs font-semibold text-accent-foreground disabled:opacity-50">
          {busy ? "Creating…" : "Create"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="min-h-9 rounded-md px-3 text-xs text-muted hover:text-foreground">
          Cancel
        </button>
      </div>
    </form>
  );
}

/** "Decline" for a workspace invite. */
export function DeclineInvite({ inviteId, workspaceName, disabled, onError }: { inviteId: string; workspaceName: string; disabled?: boolean; onError: (message: string) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={disabled || busy}
      onClick={async () => {
        if (!window.confirm(`Decline the invite to ${workspaceName}? Someone there would need to invite you again.`)) return;
        setBusy(true);
        const { error } = await getSupabaseBrowser().rpc("decline_invite", { invite_id: inviteId });
        setBusy(false);
        if (error) onError(friendly(error.message, "Couldn't decline the invite. Please try again."));
        else router.refresh();
      }}
      className="min-h-9 shrink-0 rounded-md px-2 text-xs text-muted hover:text-danger disabled:opacity-50"
    >
      {busy ? "…" : "Decline"}
    </button>
  );
}
