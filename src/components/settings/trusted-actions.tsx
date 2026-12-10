"use client";

import { Loader2, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { TrustRule } from "@/lib/baba/trusted-actions";
import type { MemberRecord } from "@/types/app-data";

function when(iso: string) {
  return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/**
 * Settings → AI & spending → Trusted actions: steps Baba may do without asking (made from an
 * approval card, see lib/baba/trusted-actions). Everyone sees the list; owners and admins remove.
 */
export function TrustedActions({ workspaceId, canManage, members }: { workspaceId: string; canManage: boolean; members: MemberRecord[] }) {
  const [state, setState] = useState<{ loading: boolean; available?: boolean; rules: TrustRule[]; error?: string }>({ loading: true, rules: [] });
  const [removing, setRemoving] = useState<string | null>(null);
  const names = new Map(members.map((m) => [m.userId, m.name || m.email]));

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/baba/trusted-actions?workspaceId=${encodeURIComponent(workspaceId)}`, { cache: "no-store" })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as { available?: boolean; rules?: TrustRule[]; error?: string };
        if (!response.ok) throw new Error(body.error ?? "Couldn't load the trusted actions.");
        if (!cancelled) setState({ loading: false, available: body.available, rules: body.rules ?? [] });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ loading: false, rules: [], error: error instanceof Error ? error.message : "Couldn't load the trusted actions." });
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  async function remove(rule: TrustRule) {
    setRemoving(rule.id);
    try {
      const response = await fetch("/api/baba/trusted-actions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, id: rule.id }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok && response.status !== 404) throw new Error(body.error ?? "Couldn't remove it.");
      setState((s) => ({ ...s, error: undefined, rules: s.rules.filter((r) => r.id !== rule.id) }));
    } catch (error) {
      setState((s) => ({ ...s, error: error instanceof Error ? error.message : "Couldn't remove it." }));
    } finally {
      setRemoving(null);
    }
  }

  return (
    <div className="rounded-xl border border-border bg-surface-raised p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <ShieldCheck aria-hidden="true" className="size-4 text-accent" />
        Trusted actions
      </p>
      <p className="mt-1 text-xs text-muted">
        Steps Baba may do without asking each time. Only redeploying a Vercel project or Cloudflare site, and pointing one domain at Vercel or putting its DNS back, can be trusted (other DNS edits always ask), by an owner or
        admin, from the approval card (&quot;Approve, and let Baba do this without asking&quot;). Every use is in the change log.
      </p>

      {state.loading ? (
        <p className="mt-3 flex items-center gap-2 text-xs text-muted">
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> Loading…
        </p>
      ) : state.available === false ? (
        <p className="mt-3 text-xs text-subtle">Not set up on this server yet, so Baba always asks.</p>
      ) : state.rules.length === 0 ? (
        <p className="mt-3 text-xs text-subtle">None. Baba asks before every change outside the app.</p>
      ) : (
        <ul className="mt-3 divide-y divide-border rounded-control border border-border bg-surface">
          {state.rules.map((rule) => (
            <li key={rule.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-sm">
                <p className="break-words text-foreground">{rule.label.charAt(0).toUpperCase() + rule.label.slice(1)}</p>
                <p className="text-xs text-subtle">
                  {rule.expiresAt ? `Until ${when(rule.expiresAt)}` : "Until removed"}
                  {rule.createdBy && names.get(rule.createdBy) ? ` · allowed by ${names.get(rule.createdBy)}` : ""}
                  {rule.useCount > 0 ? ` · used ${rule.useCount} time${rule.useCount === 1 ? "" : "s"}${rule.lastUsedAt ? `, last ${when(rule.lastUsedAt)}` : ""}` : " · not used yet"}
                </p>
              </div>
              {canManage && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="shrink-0 self-start sm:self-auto"
                  onClick={() => void remove(rule)}
                  loading={removing === rule.id}
                  disabled={removing !== null}
                  aria-label={`Stop allowing ${rule.label} without asking`}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {state.error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {state.error}
        </p>
      )}
    </div>
  );
}
