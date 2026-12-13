"use client";

import { RotateCcw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import { undoBabaAction, type UndoListItem } from "@/lib/baba/client";
import { cn } from "@/lib/utils";

/** "Recently approved": approved steps from the last 7 days that can be put back, each with Undo. */
export function UndoList({ initial }: { initial: UndoListItem[] }) {
  const [undos, setUndos] = useState(initial);
  if (!undos.length) return null;
  const update = (id: string, patch: Partial<UndoListItem>) => setUndos((list) => list.map((u) => (u.id === id ? { ...u, ...patch } : u)));
  return (
    <section aria-labelledby="undo-heading" className="space-y-3">
      <div>
        <h2 id="undo-heading" className="text-base font-semibold text-foreground">
          Recently approved
        </h2>
        <p className="text-sm text-muted">Steps you approved in the last 7 days that can be put back. Undo runs straight away.</p>
      </div>
      <ul className="space-y-2">
        {undos.map((u) => (
          <li key={u.id}>
            <UndoItem undo={u} onChange={(patch) => update(u.id, patch)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function UndoItem({ undo, onChange }: { undo: UndoListItem; onChange: (patch: Partial<UndoListItem>) => void }) {
  const [stage, setStage] = useState<"idle" | "confirm" | "busy">("idle");
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  async function run() {
    setStage("busy");
    setMessage(undefined);
    try {
      setMessage({ ok: true, text: await undoBabaAction(undo.id) });
      onChange({ status: "done", canUndo: false });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "Couldn't undo it. Please try again." });
    }
    setStage("idle");
  }
  return (
    <Card className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm text-foreground">{undo.label}</p>
          <p className="text-xs text-subtle">
            Approved <LocalTime iso={undo.createdAt} />
            {undo.conversationId && (
              <>
                {" · "}
                <Link href={`${routes.ask}?c=${undo.conversationId}`} className="underline underline-offset-2 hover:text-foreground">
                  Open chat
                </Link>
              </>
            )}
          </p>
        </div>
        {undo.status === "done" && <Badge tone="neutral">Undone</Badge>}
        {undo.status === "running" && <Badge tone="warning">Undoing…</Badge>}
        {undo.status === "failed" && <Badge tone="danger">Undo didn&apos;t work</Badge>}
        {undo.canUndo && stage === "idle" && (
          <Button variant="secondary" size="sm" onClick={() => setStage("confirm")} aria-label={`Undo: ${undo.label}`}>
            <RotateCcw aria-hidden="true" className="size-3.5" />
            Undo
          </Button>
        )}
      </div>
      {undo.canUndo && stage !== "idle" && (
        <div role="group" aria-label="Confirm undo" className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-foreground">Undo this now?</p>
          <Button size="sm" onClick={run} loading={stage === "busy"} disabled={stage === "busy"}>
            Yes, undo
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setStage("idle")} disabled={stage === "busy"}>
            Keep it
          </Button>
        </div>
      )}
      {undo.status === "failed" && undo.error && <p className="text-xs text-danger">{undo.error}</p>}
      {message && (
        <p role={message.ok ? "status" : "alert"} className={cn("text-xs", message.ok ? "text-success" : "text-danger")}>
          {message.text}
        </p>
      )}
    </Card>
  );
}
