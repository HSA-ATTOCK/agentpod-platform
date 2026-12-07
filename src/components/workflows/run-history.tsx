"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { RunStatusBadge } from "@/components/pages/run-status-badge";
import { Button } from "@/components/ui/button";
import { LocalTime } from "@/components/ui/local-time";
import { Sheet } from "@/components/ui/sheet";
import { routes } from "@/config/routes";
import { formatCents, formatDuration } from "@/lib/format";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { TaskStatus } from "@/types/app-data";

type Run = { id: string; status: TaskStatus; started_at: string; finished_at: string | null; cost_cents: number; error: string | null; conversation_id: string | null };

const PAGE = 25;

/** Every run of one workflow, newest first: when, how it went, how long it took, what it cost, and a link to the chat. */
export function RunHistory({ workflow, onClose }: { workflow: { id: string; name: string } | null; onClose: () => void }) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shownFor, setShownFor] = useState<string | null>(null);

  // A different workflow: start again (adjusted while rendering, not in an effect)
  if ((workflow?.id ?? null) !== shownFor) {
    setShownFor(workflow?.id ?? null);
    setRuns(null);
    setMore(false);
    setError(null);
  }

  useEffect(() => {
    if (!workflow) return;
    let cancelled = false;
    void load(workflow.id, 0).then((page) => {
      if (cancelled) return;
      if (!page) return setError("Couldn't load the runs. Please try again.");
      setRuns(page.rows);
      setMore(page.more);
    });
    return () => {
      cancelled = true;
    };
  }, [workflow]);

  async function load(id: string, from: number) {
    const { data, error: loadError } = await getSupabaseBrowser()
      .from("tasks")
      .select("id, status, started_at, finished_at, cost_cents, error, conversation_id")
      .eq("workflow_id", id)
      .order("started_at", { ascending: false })
      .order("id")
      .range(from, from + PAGE);
    if (loadError) return null;
    const rows = (data ?? []) as Run[];
    return { rows: rows.slice(0, PAGE), more: rows.length > PAGE };
  }

  async function loadMore() {
    if (!workflow || !runs) return;
    setLoading(true);
    const page = await load(workflow.id, runs.length);
    setLoading(false);
    if (!page) return setError("Couldn't load more runs. Please try again.");
    setRuns([...runs, ...page.rows]);
    setMore(page.more);
  }

  const finished = (runs ?? []).filter((r) => r.status !== "running");
  const succeeded = finished.filter((r) => r.status === "succeeded").length;

  return (
    <Sheet open={workflow !== null} onClose={onClose} side="wide-right" title={workflow ? `Runs of ${workflow.name}` : "Runs"}>
      <div className="space-y-4 p-4">
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {runs === null && !error && <p className="text-sm text-muted">Loading…</p>}
        {runs?.length === 0 && <p className="text-sm text-muted">This workflow hasn&apos;t run yet. Runs show here with how long they took and what they cost.</p>}
        {runs && runs.length > 0 && (
          <>
            <p className="text-xs text-muted">
              Showing {runs.length}
              {more ? "+" : ""} run{runs.length === 1 ? "" : "s"}
              {finished.length > 0 && ` · ${succeeded} of ${finished.length} finished ones succeeded`}
            </p>
            <ul className="divide-y divide-border rounded-card border border-border">
              {runs.map((run) => (
                <li key={run.id} className="space-y-1.5 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <RunStatusBadge status={run.status} />
                    <span className="text-xs text-muted">
                      <LocalTime iso={run.started_at} />
                    </span>
                  </div>
                  <p className="text-xs text-muted">
                    {run.finished_at ? `Took ${formatDuration(new Date(run.finished_at).getTime() - new Date(run.started_at).getTime())}` : run.status === "running" ? "Still running" : "Not finished"}
                    {` · ${formatCents(run.cost_cents)}`}
                  </p>
                  {run.error && <p className="text-xs text-danger">{run.error}</p>}
                  {run.conversation_id && (
                    <Link href={`${routes.ask}?c=${run.conversation_id}`} className="inline-flex min-h-9 items-center text-xs font-medium text-accent hover:underline">
                      Open the chat
                    </Link>
                  )}
                </li>
              ))}
            </ul>
            {more && (
              <Button variant="secondary" size="sm" loading={loading} onClick={() => void loadMore()}>
                Show older runs
              </Button>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
