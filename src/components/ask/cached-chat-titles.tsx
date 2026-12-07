"use client";

import { MessageSquare } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { readLastChatList, type CachedChatTitle } from "@/lib/chat/device-cache";

/**
 * While Ask Baba loads: the chat titles this device showed last time (instead of grey blocks),
 * so the app feels open straight away. Not clickable; the real list replaces it in a moment.
 */
export function CachedChatTitles({ fallback }: { fallback: ReactNode }) {
  const [titles, setTitles] = useState<CachedChatTitle[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readLastChatList().then((list) => {
      if (!cancelled && list?.length) setTitles(list.slice(0, 12));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!titles) return fallback;
  return (
    <ul aria-hidden="true" className="space-y-1 pt-12 opacity-70">
      {titles.map((chat) => (
        <li key={chat.id} className="flex items-center gap-2.5 rounded-control px-3 py-2.5 text-sm text-muted">
          <MessageSquare className="size-4 shrink-0 text-subtle" />
          <span className="truncate">{chat.title}</span>
        </li>
      ))}
    </ul>
  );
}
