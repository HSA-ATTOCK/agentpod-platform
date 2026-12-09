"use client";

import { AudioLines } from "lucide-react";
import { useSyncExternalStore } from "react";
import { recognitionCtor } from "./talk-mode";

const noop = () => () => {};

/** Opens talk mode (under the message box, beside the model picker). Hidden where the browser can't listen. */
export function TalkButton({ onTalk }: { onTalk: () => void }) {
  const supported = useSyncExternalStore(noop, () => recognitionCtor() !== null, () => false);
  if (!supported) return null;
  return (
    <button
      type="button"
      onClick={onTalk}
      title="Talk to Baba out loud, hands-free"
      className="ml-auto flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-muted transition-colors hover:border-accent/50 hover:bg-accent/10 hover:text-accent"
    >
      <AudioLines aria-hidden="true" className="size-4" />
      Talk
      <span className="sr-only">to Baba (hands-free)</span>
    </button>
  );
}
