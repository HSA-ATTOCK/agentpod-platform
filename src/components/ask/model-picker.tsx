"use client";

import { ChevronDown, Cpu, Lock } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { CHAT_EFFORTS, CHAT_MODELS, chatModelLabel, type ChatEffort, type ChatModelChoice, type ChatModelId } from "@/lib/baba/chat-models";
import { cn } from "@/lib/utils";

type ModelPickerProps = {
  /** The pick for new chats (null: Baba's usual setting). */
  choice: ChatModelChoice | null;
  onChange: (choice: ChatModelChoice | null) => void;
  /** What Baba runs on when nothing is picked, e.g. "Sonnet 5.5 · Medium". */
  defaultLabel: string;
  /**
   * Set when the open chat has already started: its model can't change any more. `choice` null
   * means it started on Baba's usual setting.
   */
  started?: { choice: ChatModelChoice | null } | null;
  onNewChat?: () => void;
};

const optionClasses = (checked: boolean, disabled?: boolean) =>
  cn(
    "flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors",
    checked ? "border-accent bg-accent/5" : "border-border bg-surface-raised hover:border-border-strong",
    disabled && "cursor-not-allowed opacity-50 hover:border-border",
  );

/**
 * The model and effort picker under the message box. A pick applies to new chats (Claude fixes a
 * chat's model when it starts); in a chat that has started it shows that chat's model instead.
 */
export function ModelPicker({ choice, onChange, defaultLabel, started, onNewChat }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const shown = started ? started.choice : choice;
  const label = shown ? chatModelLabel(shown) : `Default (${defaultLabel})`;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Model: ${label}. ${started ? "Set for this chat." : "Change the model and effort."}`}
        title={started ? "This chat's model. Start a new chat to use another one." : "Choose the model and effort for new chats"}
        className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
      >
        {started ? <Lock aria-hidden="true" className="size-3.5 shrink-0" /> : <Cpu aria-hidden="true" className="size-3.5 shrink-0" />}
        <span className="truncate">{label}</span>
        {!started && <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />}
      </button>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        side="bottom-on-phone"
        title={started ? "This chat's model" : "Model and effort"}
        footer={
          <div className="flex justify-end gap-2">
            {started && onNewChat && (
              <Button
                variant="secondary"
                onClick={() => {
                  setOpen(false);
                  onNewChat();
                }}
              >
                Start a new chat
              </Button>
            )}
            <Button onClick={() => setOpen(false)}>Done</Button>
          </div>
        }
      >
        {started ? (
          <div className="space-y-3 p-4 text-sm text-muted">
            <p>
              This chat runs on <strong className="text-foreground">{label}</strong>.
            </p>
            <p>
              A chat keeps the model it started with: Claude can&apos;t switch it part-way through. To use another model, start a
              new chat and pick it before your first message.
            </p>
          </div>
        ) : (
          <div className="space-y-5 p-4">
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
                  <span>
                    <span className="block text-sm font-medium text-foreground">{m.label}</span>
                    <span className="block text-xs text-muted">{m.description}</span>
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
              Used for Baba in your new chats. Specialists such as the Website Builder keep their own model. Each chat&apos;s
              spending cap still applies.
            </p>
          </div>
        )}
      </Sheet>
    </>
  );
}
