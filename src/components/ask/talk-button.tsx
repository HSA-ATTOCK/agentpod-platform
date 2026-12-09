"use client";

import { AudioLines } from "lucide-react";
import { useSyncExternalStore } from "react";
import { recognitionCtor } from "./talk-mode";

const noop = () => () => {};

/** Opens talk mode. Hidden where the browser can't listen. */
export function TalkButton({ onTalk }: { onTalk: () => void }) {
  const supported = useSyncExternalStore(noop, () => recognitionCtor() !== null, () => false);
  if (!supported) return null;
  return (
    <button
      type="button"
      onClick={onTalk}
      aria-label="Talk to Baba (hands-free)"
      title="Talk to Baba: a spoken conversation"
      className="flex size-10 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-hover hover:text-accent"
    >
      <AudioLines aria-hidden="true" className="size-5" />
    </button>
  );
}
