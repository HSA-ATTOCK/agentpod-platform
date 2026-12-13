"use client";

import { ArrowRight, ChevronDown, Cpu } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { CHAT_EFFORTS, CHAT_MODELS, chatModelLabel, sameChoice, type ChatEffort, type ChatModelChoice, type ChatModelId } from "@/lib/baba/chat-models";
import { cn } from "@/lib/utils";
import { AgentModels } from "./agent-models";

type ModelPickerProps = {
  /** The pick for new chats (null: Baba's usual setting). */
  choice: ChatModelChoice | null;
  onChange: (choice: ChatModelChoice | null) => void;
  /** What Baba runs on when nothing is picked, e.g. "Sonnet 5.5 · Medium". */
  defaultLabel: string;
  /**
   * Set when the open chat has already started: `choice` is the model it runs on (null: Baba's
   * usual setting) and `next` a change picked for it, used from the next message (undefined: none).
   */
  started?: { choice: ChatModelChoice | null; next?: ChatModelChoice | null } | null;
  /** A new model picked for the open chat that has started. */
  onChangeStarted?: (choice: ChatModelChoice | null) => void;
  /** The open chat: models can be picked for each agent in it. */
  chat?: { workspaceId: string; conversationId: string; canWrite: boolean } | null;
};

const optionClasses = (checked: boolean, disabled?: boolean) =>
  cn(
    "flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors",
    checked ? "border-accent bg-accent/5" : "border-border bg-surface-raised hover:border-border-strong",
    disabled && "cursor-not-allowed opacity-50 hover:border-border",
  );

/**
 * The model and effort picker under the message box. On the new-chat screen it sets the model for
 * new chats; in a chat that has started it changes that chat's model from the next message (Baba
 * carries on in a new Claude session on that model, with the conversation so far: see
 * lib/baba/model-switch).
 */
export function ModelPicker({ choice: newChatChoice, onChange: onNewChatChange, defaultLabel, started, onChangeStarted, chat }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const nameOf = (c: ChatModelChoice | null) => (c ? chatModelLabel(c) : `Default (${defaultLabel})`);
  const switching = started && started.next !== undefined && !sameChoice(started.next, started.choice);
  // What the options show as picked, and where a pick goes
  const choice = started ? (started.next !== undefined ? started.next : started.choice) : newChatChoice;
  const onChange = (next: ChatModelChoice | null) => (started ? onChangeStarted?.(next) : onNewChatChange(next));
  const label = started ? nameOf(started.choice) : nameOf(newChatChoice);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Model: ${label}${switching ? `, switching to ${nameOf(started.next ?? null)} with your next message` : ""}. Change the model and effort.`}
        title={started ? "This chat's model. Change it for your next message." : "Choose the model and effort for new chats"}
        className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
      >
        <Cpu aria-hidden="true" className="size-3.5 shrink-0" />
        <span className={cn("truncate", switching && "line-through opacity-60")}>{label}</span>
        {switching && (
          <>
            <ArrowRight aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate text-accent">{nameOf(started.next ?? null)}</span>
          </>
        )}
        <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
      </button>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        side="bottom-on-phone"
        title={started ? "This chat's model" : "Model and effort"}
        footer={
          <div className="flex justify-end">
            <Button onClick={() => setOpen(false)}>Done</Button>
          </div>
        }
      >
        <div className="space-y-5 p-4">
          {started && (
            <div className="space-y-1.5 rounded-xl border border-border bg-surface-raised p-3 text-sm text-muted" role="status">
              <p>
                This chat runs on <strong className="text-foreground">{nameOf(started.choice)}</strong>.
                {switching && (
                  <>
                    {" "}
                    From your next message it switches to <strong className="text-accent">{nameOf(started.next ?? null)}</strong>.
                  </>
                )}
              </p>
              <p className="text-xs">Baba takes the conversation so far and the files it made over to the new model.</p>
            </div>
          )}
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-semibold text-foreground">Model</legend>
            <label className={optionClasses(choice === null)}>
              <input type="radio" name="chat-model" className="mt-1 accent-[var(--color-accent)]" checked={choice === null} onChange={() => onChange(null)} />
              <span>
                <span className="block text-sm font-medium text-foreground">Default</span>
                <span className="block text-xs text-muted">Baba&apos;s usual setting: {defaultLabel}.</span>
              </span>
            </label>
            {CHAT_MODELS.map((m) => (
              <label key={m.id} className={optionClasses(choice?.model === m.id)}>
                <input
                  type="radio"
                  name="chat-model"
                  className="mt-1 accent-[var(--color-accent)]"
                  checked={choice?.model === m.id}
                  onChange={() => onChange({ model: m.id as ChatModelId, effort: choice?.effort ?? "medium" })}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <span className="text-sm font-medium text-foreground">{m.label}</span>
                    <span className="text-xs text-muted">
                      <span aria-hidden="true" className="font-semibold tracking-tight">
                        <span className="text-warning">{"$".repeat(m.price.level)}</span>
                        <span className="text-subtle opacity-40">{"$".repeat(4 - m.price.level)}</span>
                      </span>{" "}
                      {m.price.relative}
                    </span>
                  </span>
                  <span className="block text-xs text-muted">{m.description}</span>
                  <span className="block text-[11px] text-subtle">{m.price.perMillion} per million tokens</span>
                </span>
              </label>
            ))}
          </fieldset>

          <fieldset className="space-y-2" disabled={choice === null}>
            <legend className="mb-2 text-sm font-semibold text-foreground">Effort</legend>
            {choice === null && <p className="text-xs text-subtle">Pick a model above to choose the effort.</p>}
            <div className="grid grid-cols-3 gap-2">
              {CHAT_EFFORTS.map((e) => (
                <label key={e.id} className={cn(optionClasses(choice?.effort === e.id, choice === null), "flex-col gap-1 p-2.5")}>
                  <span className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="chat-effort"
                      className="accent-[var(--color-accent)]"
                      checked={choice?.effort === e.id}
                      onChange={() => choice && onChange({ ...choice, effort: e.id as ChatEffort })}
                    />
                    <span className="text-sm font-medium text-foreground">{e.label}</span>
                  </span>
                  <span className="text-[11px] leading-4 text-muted">{e.description}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <p className="text-xs text-subtle">
            {started ? "Used for Baba and every specialist in this chat" : "Used for Baba and every specialist in your new chats"}.
            Default: each agent uses the model the platform admin set for it. Each chat&apos;s spending cap still applies.
          </p>

          {chat && open && (
            <AgentModels
              workspaceId={chat.workspaceId}
              conversationId={chat.conversationId}
              chatLabel={choice ? chatModelLabel(choice) : null}
              canWrite={chat.canWrite}
            />
          )}
          <p className="text-xs text-subtle">
            Prices are Anthropic&apos;s list prices; a token is about ¾ of a word. Every message re-reads the chat so far, so long
            chats cost more per message whatever the model: &ldquo;Continue in a fresh chat&rdquo; (in the chat&apos;s menu) starts
            again with a short summary.
          </p>
        </div>
      </Sheet>
    </>
  );
}
