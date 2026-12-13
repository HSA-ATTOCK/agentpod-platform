"use client";

import { useEffect, useState } from "react";
import { CHAT_EFFORTS, CHAT_MODELS, chatModelLabel, parseChatModel, type ChatModelChoice } from "@/lib/baba/chat-models";
import type { AgentPicks } from "@/lib/baba/agent-models-core";

type Agent = { key: string; name: string; admin: string | null };
type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; available: boolean; agents: Agent[]; picks: AgentPicks };

const OPTIONS = CHAT_MODELS.flatMap((m) => CHAT_EFFORTS.map((e) => ({ model: m.id, effort: e.id }) as ChatModelChoice));
const value = (c: ChatModelChoice | undefined) => (c ? `${c.model}|${c.effort}` : "");

/**
 * Models per agent in one chat (lib/baba/agent-models): each agent follows the chat's model unless
 * one is picked for it here. Used from the chat's next message; the picks stay with this chat.
 */
export function AgentModels({ workspaceId, conversationId, chatLabel, canWrite }: { workspaceId: string; conversationId: string; chatLabel: string | null; canWrite: boolean }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let gone = false;
    fetch(`/api/baba/agent-models?workspaceId=${workspaceId}&conversation=${conversationId}`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (gone) return;
        if (!res.ok) setState({ status: "error", message: data.error ?? "Couldn't load the agents." });
        else setState({ status: "ready", available: Boolean(data.available), agents: data.agents ?? [], picks: data.picks ?? {} });
      })
      .catch(() => !gone && setState({ status: "error", message: "Couldn't load the agents. Check your connection." }));
    return () => {
      gone = true;
    };
  }, [workspaceId, conversationId]);

  async function change(agentKey: string, raw: string) {
    if (state.status !== "ready") return;
    const [model, effort] = raw.split("|");
    const pick = raw ? parseChatModel({ model, effort }) : null;
    setSaving(agentKey);
    setSaved(false);
    try {
      const res = await fetch("/api/baba/agent-models", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, conversationId, agentKey, pick }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setState({ status: "error", message: data.error ?? "Couldn't save the model." });
      else {
        setState({ ...state, picks: data.picks ?? {} });
        setSaved(true);
      }
    } catch {
      setState({ status: "error", message: "Couldn't save the model. Check your connection." });
    } finally {
      setSaving(null);
    }
  }

  return (
    <section aria-labelledby="agent-models-title" className="space-y-2" data-testid="agent-models">
      <h3 id="agent-models-title" className="text-sm font-semibold text-foreground">
        Each agent in this chat
      </h3>
      <p className="text-xs text-muted">Pick a different model for one agent, only in this chat. Used from your next message.</p>
      {state.status === "loading" && <p className="text-xs text-subtle">Loading the agents…</p>}
      {state.status === "error" && (
        <p role="alert" className="text-xs text-warning">
          {state.message}
        </p>
      )}
      {state.status === "ready" && !state.available && (
        <p className="text-xs text-subtle">Not available yet: a database update still has to be run (Admin → System health).</p>
      )}
      {state.status === "ready" && state.available && (
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface-raised">
          {state.agents.map((agent) => {
            const follow = chatLabel ?? agent.admin ?? "the admin's setting";
            const id = `agent-model-${agent.key}`;
            return (
              <li key={agent.key} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                <label htmlFor={id} className="min-w-0 text-sm font-medium text-foreground">
                  {agent.name}
                </label>
                <select
                  id={id}
                  value={value(state.picks[agent.key])}
                  disabled={!canWrite || saving !== null}
                  onChange={(e) => void change(agent.key, e.target.value)}
                  className="h-9 max-w-full rounded-lg border border-border bg-surface px-2 text-xs text-foreground"
                >
                  <option value="">Same as the chat ({follow})</option>
                  {OPTIONS.map((c) => (
                    <option key={value(c)} value={value(c)}>
                      {chatModelLabel(c)}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>
      )}
      {saved && (
        <p role="status" className="text-xs text-accent">
          Saved. Your next message in this chat uses it.
        </p>
      )}
    </section>
  );
}
