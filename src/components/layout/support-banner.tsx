"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { LocalTime } from "@/components/ui/local-time";

/**
 * Shown across the app while a platform administrator is in a customer's workspace as Baba support
 * (src/lib/platform/support-access.ts): whose workspace it is, until when, and a Leave button.
 */
export function SupportBanner({ workspaceId, workspaceName, expiresAt }: { workspaceId: string; workspaceName: string; expiresAt: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function leave() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/workspaces/${workspaceId}/support`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "leave" }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) setError(data.error ?? `The server answered ${response.status}.`);
      else router.push(`/admin/workspaces/${workspaceId}`);
    } catch {
      setError("Couldn't reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="status" data-testid="support-banner" className="border-b border-info/30 bg-info/10 px-4 py-2 text-center text-sm text-foreground">
      You&apos;re in <strong>{workspaceName}</strong> as Baba support until <LocalTime iso={expiresAt} />. Your messages are marked &quot;Baba support&quot; and its owners were told.{" "}
      <button type="button" onClick={leave} disabled={busy} className="font-medium text-info underline underline-offset-2 hover:no-underline disabled:opacity-60">
        {busy ? "Leaving…" : "Leave"}
      </button>
      {error && <span className="ml-2 text-danger">{error}</span>}
    </div>
  );
}
