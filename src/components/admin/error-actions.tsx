"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";

/** Resolve / reopen / delete one kind of error (Admin → Errors). */
export function ErrorActions({ fingerprint, resolved }: { fingerprint: string; resolved: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: "resolve" | "reopen" | "delete") {
    if (action === "delete" && !window.confirm("Delete this error and its count? It comes back if it happens again.")) return;
    setBusy(action);
    setError(null);
    const response = await fetch("/api/admin/errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fingerprint, action }),
    }).catch(() => null);
    setBusy(null);
    if (!response?.ok) {
      const data = (await response?.json().catch(() => ({}))) as { error?: string } | undefined;
      setError(data?.error ?? "Couldn't save that. Please try again.");
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {resolved ? (
        <Button size="sm" variant="secondary" onClick={() => void run("reopen")} loading={busy === "reopen"} loadingText="Reopening…">
          Reopen
        </Button>
      ) : (
        <Button size="sm" onClick={() => void run("resolve")} loading={busy === "resolve"} loadingText="Saving…">
          Mark resolved
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={() => void run("delete")} loading={busy === "delete"} loadingText="Deleting…">
        Delete
      </Button>
      {error && (
        <p role="alert" className="w-full text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
